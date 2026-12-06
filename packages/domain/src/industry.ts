import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { permissionsOf, SYSTEM_ROLES } from '@crm/auth';
import { audit } from './audit';
import { invalid } from './errors';
import { LABEL_COLORS } from './inbox';
import { industryCatalog, industryPack, IndustryKey, type IndustryPack } from './industry-packs';
import { json } from './json';
import { normalizeUnitDecimals } from './products';
import { ensureTaskTypes } from './tasks';
import { WORKFLOW_TEMPLATES } from './workflow-templates';

export * from './industry-packs';

/** Những gì một lần áp gói đã thêm (đếm theo loại), lưu vào industry_pack_applications.added. */
export type PackAdded = Record<'pipelines' | 'stages' | 'salesReasons' | 'productCategories' | 'customFields' | 'inboxLabels' | 'cannedResponses' | 'knowledgeDocs' | 'workflows' | 'taskTypes', number>;

/**
 * Áp gói ngành cho cửa hàng: chỉ THÊM phần còn thiếu, không sửa hay xóa cái đang có (cửa hàng có thể đã chỉnh, dữ liệu thật đã gắn vào).
 * Áp lần đầu khi tạo cửa hàng (cùng transaction với signup) và áp bổ sung khi gói có phiên bản mới. Áp lại cùng phiên bản không sinh trùng.
 * Mục chưa có bảng (loại việc M7, báo cáo M9) để module đó đọc thẳng từ gói.
 */
export async function applyIndustryPack(tx: Tx, tenantId: string, actor: Actor): Promise<{ industry: IndustryKey; version: number; added: PackAdded }> {
  const t = await tx.selectFrom('tenants').select('industry').where('id', '=', tenantId).executeTakeFirstOrThrow();
  const pack = industryPack(t.industry);
  const added: PackAdded = { pipelines: 0, stages: 0, salesReasons: 0, productCategories: 0, customFields: 0, inboxLabels: 0, cannedResponses: 0, knowledgeDocs: 0, workflows: 0, taskTypes: 0 };
  const lower = (s: string) => s.trim().toLowerCase();

  // Pipeline: cửa hàng chưa có pipeline nào thì tạo pipeline của ngành. Đã có pipeline cùng tên thì thêm bước còn thiếu vào trước bước Thắng.
  const pipelines = await tx.selectFrom('pipelines').select(['id', 'name']).where('tenant_id', '=', tenantId).execute();
  const same = pipelines.find((p) => lower(p.name) === lower(pack.pipeline.name));
  if (!pipelines.length) {
    const pipelineId = newId();
    await tx.insertInto('pipelines').values({ tenant_id: tenantId, id: pipelineId, name: pack.pipeline.name, position: 0 }).execute();
    await tx.insertInto('pipeline_stages').values(pack.pipeline.stages.map((s, i) => ({
      tenant_id: tenantId, id: newId(), pipeline_id: pipelineId, name: s.name, position: i, probability: s.probability, rot_days: s.rotDays ?? null,
      is_won: s.kind === 'won', is_lost: s.kind === 'lost',
    }))).execute();
    added.pipelines = 1; added.stages = pack.pipeline.stages.length;
  } else if (same) {
    const stages = await tx.selectFrom('pipeline_stages').select(['name', 'position', 'is_won', 'is_lost']).where('tenant_id', '=', tenantId).where('pipeline_id', '=', same.id).orderBy('position').execute();
    const have = new Set(stages.map((s) => lower(s.name)));
    const missing = pack.pipeline.stages.filter((s) => s.kind === 'open' && !have.has(lower(s.name)));
    if (missing.length) {
      // Dời bước Thắng/Thua ra sau để bước mới nằm trước chúng
      const firstClosed = stages.find((s) => s.is_won || s.is_lost)?.position ?? stages.length;
      await tx.updateTable('pipeline_stages').set({ position: sql`position + ${missing.length}` }).where('tenant_id', '=', tenantId).where('pipeline_id', '=', same.id).where('position', '>=', firstClosed).execute();
      await tx.insertInto('pipeline_stages').values(missing.map((s, i) => ({
        tenant_id: tenantId, id: newId(), pipeline_id: same.id, name: s.name, position: firstClosed + i, probability: s.probability, rot_days: s.rotDays ?? null,
      }))).execute();
      added.stages = missing.length;
    }
  }

  // Lý do thắng thua, loại lead, hủy đơn
  const reasons = await tx.selectFrom('sales_reasons').select(['kind', 'label', 'position']).where('tenant_id', '=', tenantId).execute();
  const reasonRows = (Object.keys(pack.salesReasons) as (keyof IndustryPack['salesReasons'])[]).flatMap((kind) => {
    const have = reasons.filter((r) => r.kind === kind);
    let pos = Math.max(-1, ...have.map((r) => r.position));
    return pack.salesReasons[kind].filter((label) => !have.some((r) => lower(r.label) === lower(label)))
      .map((label) => ({ tenant_id: tenantId, id: newId(), kind, label, needs_note: /^khác$/i.test(label.trim()), position: ++pos }));
  });
  if (reasonRows.length) await tx.insertInto('sales_reasons').values(reasonRows).execute();
  added.salesReasons = reasonRows.length;

  // Danh mục sản phẩm
  const cats = new Set((await tx.selectFrom('product_categories').select('name').where('tenant_id', '=', tenantId).execute()).map((c) => lower(c.name)));
  const catRows = pack.productCategories.filter((c) => !cats.has(lower(c))).map((name, i) => ({ tenant_id: tenantId, id: newId(), name, position: cats.size + i }));
  if (catRows.length) await tx.insertInto('product_categories').values(catRows).execute();
  added.productCategories = catRows.length;

  // Trường tùy chỉnh (theo entity + key)
  const fields = new Set((await tx.selectFrom('custom_field_defs').select(['entity', 'key']).where('tenant_id', '=', tenantId).execute()).map((f) => `${f.entity}:${f.key}`));
  // Bắt buộc theo giai đoạn: gói ghi tên giai đoạn của pipeline ngành, ở đây đổi sang id giai đoạn của cửa hàng
  const stageIds = new Map((await tx.selectFrom('pipeline_stages').innerJoin('pipelines', 'pipelines.id', 'pipeline_stages.pipeline_id')
    .select(['pipeline_stages.id', 'pipeline_stages.name']).where('pipeline_stages.tenant_id', '=', tenantId).where('pipelines.name', '=', pack.pipeline.name).execute())
    .map((r) => [lower(r.name), r.id]));
  const nextPos = new Map<string, number>();
  for (const r of await tx.selectFrom('custom_field_defs').select(['entity', (eb) => eb.fn.max('position').as('p')]).where('tenant_id', '=', tenantId).groupBy('entity').execute()) nextPos.set(r.entity, Number(r.p) + 1);
  const fieldRows = pack.customFields.filter((f) => !fields.has(`${f.entity}:${f.key}`)).map((f) => {
    const position = nextPos.get(f.entity) ?? 0;
    nextPos.set(f.entity, position + 1);
    const requiredAt = (f.requiredAt ?? []).map((st) => (f.entity === 'deal' ? stageIds.get(lower(st)) : st)).filter((x): x is string => !!x);
    return {
      tenant_id: tenantId, id: newId(), entity: f.entity, key: f.key, label: f.label, type: f.type, options: json(f.options ?? []),
      required: f.required ?? false, sensitive: f.sensitive ?? false, position, source: 'pack',
      group_name: f.group ?? null, help_text: f.help ?? null, min_value: f.min ?? null, max_value: f.max ?? null, max_length: f.maxLength ?? null,
      required_at: json(requiredAt), view_roles: f.viewRoles ?? [], edit_roles: f.editRoles ?? [], ref_entity: f.refEntity ?? null, formula: f.formula ?? null,
      default_value: f.defaultValue === undefined ? null : json(f.defaultValue),
    };
  });
  if (fieldRows.length) await tx.insertInto('custom_field_defs').values(fieldRows).execute();
  added.customFields = fieldRows.length;

  // Nhãn hội thoại và trả lời mẫu dùng chung (M4)
  const labels = new Set((await tx.selectFrom('inbox_labels').select('name').where('tenant_id', '=', tenantId).execute()).map((l) => lower(l.name)));
  const labelRows = pack.conversationLabels.filter((l) => !labels.has(lower(l))).map((name, i) => ({
    tenant_id: tenantId, id: newId(), name, color: LABEL_COLORS[(labels.size + i) % LABEL_COLORS.length]!, position: labels.size + i,
  }));
  if (labelRows.length) await tx.insertInto('inbox_labels').values(labelRows).execute();
  added.inboxLabels = labelRows.length;
  const canned = new Set((await tx.selectFrom('canned_responses').select('shortcut').where('tenant_id', '=', tenantId).where('scope', '=', 'shared').execute()).map((c) => lower(c.shortcut)));
  const cannedRows = pack.cannedResponses.filter((c) => !canned.has(lower(c.shortcut))).map((c) => ({
    tenant_id: tenantId, id: newId(), title: c.title, shortcut: c.shortcut, body: c.content, scope: 'shared' as const,
  }));
  if (cannedRows.length) await tx.insertInto('canned_responses').values(cannedRows).execute();
  added.cannedResponses = cannedRows.length;

  // Kiến thức AI khởi đầu: đánh dấu là mẫu để chủ cửa hàng sửa thành chính sách thật
  const docs = new Set((await tx.selectFrom('knowledge_docs').select('title').where('tenant_id', '=', tenantId).execute()).map((d) => lower(d.title)));
  const docRows = pack.knowledgeDocs.filter((d) => !docs.has(lower(d.title))).map((d) => ({ tenant_id: tenantId, id: newId(), title: d.title, content: d.content, is_template: true }));
  if (docRows.length) await tx.insertInto('knowledge_docs').values(docRows).execute();
  added.knowledgeDocs = docRows.length;

  // Workflow mẫu gợi ý cho ngành: tạo ở trạng thái nháp (chưa chạy), mỗi mẫu một lần
  const wfs = new Set((await tx.selectFrom('workflows').select('template_key').where('tenant_id', '=', tenantId).where('template_key', 'is not', null).execute()).map((w) => w.template_key));
  const wfRows = pack.workflowTemplates.filter((k) => !wfs.has(k)).map((k) => WORKFLOW_TEMPLATES.find((t) => t.key === k)!).map((tpl) => ({
    tenant_id: tenantId, id: newId(), name: tpl.name, description: tpl.description, draft: json(tpl.definition), active_version: null, template_key: tpl.key,
    trigger_kind: String((tpl.definition.nodes.find((n) => n.type === 'trigger')?.config as { kind?: string } | undefined)?.kind ?? 'manual'),
    owner_id: null, created_by: null,
  }));
  if (wfRows.length) await tx.insertInto('workflows').values(wfRows).execute();
  added.workflows = wfRows.length;

  // Loại việc của ngành và loại mặc định (M7)
  added.taskTypes = await ensureTaskTypes(tx, tenantId);

  // Giờ mở cửa theo ngành: chỉ điền khi cửa hàng chưa tự cài (chủ sửa lại ở Thông tin cửa hàng)
  if (pack.businessHours && Object.keys(pack.businessHours).length) {
    const cur = await tx.selectFrom('tenants').select('business_hours').where('id', '=', tenantId).executeTakeFirstOrThrow();
    if (!Object.keys((cur.business_hours ?? {}) as object).length) {
      await tx.updateTable('tenants').set({ business_hours: json(pack.businessHours) }).where('id', '=', tenantId).execute();
    }
  }
  // Số lượng lẻ theo đơn vị tính (nội thất: md, m²): chỉ thêm đơn vị cửa hàng chưa cấu hình
  if (pack.quantityDecimals && Object.keys(pack.quantityDecimals.byUnit).length) {
    const cur = await tx.selectFrom('tenants').select('commerce_settings').where('id', '=', tenantId).executeTakeFirstOrThrow();
    const cs = (cur.commerce_settings ?? {}) as Record<string, unknown>;
    const have = (cs.quantityDecimals ?? {}) as Record<string, number>;
    const want = normalizeUnitDecimals(pack.quantityDecimals.byUnit);
    const missing = Object.fromEntries(Object.entries(want).filter(([k]) => !(k in have)));
    if (Object.keys(missing).length) {
      await tx.updateTable('tenants').set({ commerce_settings: json({ ...cs, quantityDecimals: { ...have, ...missing } }) }).where('id', '=', tenantId).execute();
    }
  }

  // Quy tắc AI của ngành (phòng khám: không chẩn đoán) đưa vào lời dặn của agent bán hàng nếu chủ cửa hàng chưa viết gì
  if (pack.privacy?.aiRule) {
    await tx.updateTable('agent_configs').set({ persona: pack.privacy.aiRule }).where('tenant_id', '=', tenantId).where('agent_key', '=', 'sales_chat').where('persona', '=', '').execute();
  }

  // Vai trò được xem trường nhạy cảm theo ngành (phòng khám: bác sĩ) và quyền cấp thêm theo ngành (BĐS: kế toán xem giao dịch), chỉ thêm, không bớt
  // Vai trò hệ thống chưa sửa không có dòng trong bảng roles: ghi dòng mới từ quyền mặc định cộng quyền thêm
  const grants = new Map<'sales' | 'support' | 'accountant', string[]>();
  for (const key of pack.privacy?.sensitiveRoles ?? []) grants.set(key, ['contact:sensitive']);
  for (const [key, perms] of Object.entries(pack.extraPermissions ?? {}) as ['sales' | 'support' | 'accountant', string[]][]) grants.set(key, [...(grants.get(key) ?? []), ...perms]);
  for (const [key, extra] of grants) {
    // Lọc theo tenant vì lúc đăng ký chạy bằng withSystem (không có RLS)
    const row = await tx.selectFrom('roles').select('permissions').where('tenant_id', '=', tenantId).where('key', '=', key).executeTakeFirst();
    const base: string[] = row ? row.permissions : [...permissionsOf(key)];
    const missing = extra.filter((x) => !base.includes(x));
    if (!missing.length) continue;
    const permissions = [...base, ...missing];
    await tx.insertInto('roles').values({ tenant_id: tenantId, key, name: SYSTEM_ROLES[key].name, description: null, permissions, data_scope: SYSTEM_ROLES[key].dataScope, is_system: true })
      .onConflict((oc) => oc.columns(['tenant_id', 'key']).doUpdateSet({ permissions, updated_at: new Date() })).execute();
  }

  // Bất động sản: bật giữ chỗ căn có hạn (Q2) nếu cửa hàng chưa cấu hình
  if (pack.unitHold) {
    const cur = await tx.selectFrom('tenants').select('commerce_settings').where('id', '=', tenantId).executeTakeFirstOrThrow();
    const cs = (cur.commerce_settings ?? {}) as Record<string, unknown>;
    if (!cs.unitHold) {
      const { defaultHoldHours, maxHoldsPerSales, autoReleaseOnExpire } = pack.unitHold;
      await tx.updateTable('tenants').set({ commerce_settings: json({ ...cs, unitHold: { enabled: true, defaultHoldHours, maxHoldsPerSales, autoReleaseOnExpire } }) }).where('id', '=', tenantId).execute();
    }
  }

  await tx.insertInto('industry_pack_applications').values({
    tenant_id: tenantId, id: newId(), industry: pack.key, version: pack.version, added: json(added), applied_by: actor.id,
  }).execute();
  await audit(tx, tenantId, actor, 'industry_pack.apply', 'tenants', tenantId, null, { industry: pack.key, version: pack.version, added });
  await enqueue(tx, Topics.IndustryPackApplied, createEvent({ type: Topics.IndustryPackApplied, tenantId, actor, data: { industry: pack.key, version: pack.version, added } }));
  return { industry: pack.key, version: pack.version, added };
}

/** Ngành của cửa hàng, phiên bản đã áp, gói có bản mới hơn không; kèm tên gọi và màn chính cho giao diện. */
export async function getIndustryInfo(tx: Tx, tenantId: string) {
  const t = await tx.selectFrom('tenants').select('industry').where('id', '=', tenantId).executeTakeFirstOrThrow();
  const pack = industryPack(t.industry);
  const last = await tx.selectFrom('industry_pack_applications').select(['version', 'applied_at', 'added']).where('tenant_id', '=', tenantId).where('industry', '=', pack.key)
    .orderBy('applied_at', 'desc').executeTakeFirst();
  return {
    industry: pack.key, name: pack.name, description: pack.description, version: pack.version,
    appliedVersion: last?.version ?? null, appliedAt: last?.applied_at ?? null, updateAvailable: !last || last.version < pack.version,
    labels: pack.labels, ui: pack.ui, leadSources: pack.leadSources, taskTypes: pack.taskTypes, reports: pack.reports,
  };
}

/** Áp bổ sung khi gói có phiên bản mới (chủ cửa hàng bấm). Đang dùng bản mới nhất thì báo lỗi. */
export async function upgradeIndustryPack(tx: Tx, tenantId: string, actor: Actor) {
  const info = await getIndustryInfo(tx, tenantId);
  if (!info.updateAvailable) throw invalid('Cửa hàng đang dùng phiên bản gói ngành mới nhất');
  return applyIndustryPack(tx, tenantId, actor);
}

/** Mã ngành từ đầu vào đăng ký: nhận mã trong danh mục; chữ tự do của hệ thống cũ hoặc "Khác" về bán lẻ. */
export function toIndustryKey(v: string | null | undefined): IndustryKey {
  const r = IndustryKey.safeParse(v);
  return r.success ? r.data : 'retail';
}

export { industryCatalog };
