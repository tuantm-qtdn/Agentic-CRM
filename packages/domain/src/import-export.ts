import ExcelJS from 'exceljs';
import type { Actor } from '@crm/contracts';
import type { Tx } from '@crm/db';
import { z } from 'zod';
import { CONSENT_CHANNELS, recordConsent } from './consent';
import { createContact, listContacts, updateContact, type ContactFilter } from './contacts';
import { canEditField, canViewField, coerceCustomValue, CUSTOM_TYPE_LABEL, listCustomFields, refTitles, type CustomEntity, type CustomFieldDef } from './custom-fields';
import { DomainError, invalid } from './errors';
import { captureLead } from './leads';
import type { ListQuery } from './list';
import { normalizeVnPhone, removeVietnameseTones } from './phone';
import { createProduct, CreateProductInput, saveCategory, updateProduct, UpdateProductInput } from './products';
import { contactScope, type DataAccess } from './scope';

/** Giới hạn mỗi lần: xuất tối đa 50.000 dòng, nhập tối đa 5.000 dòng. */
export const EXPORT_MAX_ROWS = 50_000;
export const IMPORT_MAX_ROWS = 5_000;

type Col = { header: string; key: string; width: number; get: (r: Record<string, any>) => unknown; custom?: CustomFieldDef };

const BASE_COLS: Col[] = [
  { header: 'Họ tên', key: 'fullName', width: 28, get: (r) => r.full_name },
  { header: 'Số điện thoại', key: 'phone', width: 16, get: (r) => r.phone },
  { header: 'Email', key: 'email', width: 28, get: (r) => r.email },
  { header: 'Nhãn', key: 'tags', width: 24, get: (r) => (r.tags ?? []).join(', ') },
  { header: 'Email người phụ trách', key: 'ownerEmail', width: 26, get: (r) => r.owner_email },
];

/** Tên hiển thị cho ô nhân viên, liên kết khi xuất Excel. */
type Names = { users: Map<string, string>; refs: Map<string, string> };
const customCols = (defs: CustomFieldDef[], names?: Names): Col[] => defs.map((d) => ({
  header: d.label, key: `custom.${d.key}`, width: Math.max(14, d.label.length + 4), custom: d,
  get: (r) => {
    const v = (r.custom ?? {})[d.key];
    if (v === undefined || v === null) return null;
    if (d.type === 'boolean') return v ? 'Có' : 'Không';
    if (d.type === 'multiselect') return (v as string[]).join(', ');
    if (d.type === 'date') return new Date(`${v}T00:00:00Z`);
    if (d.type === 'user') return names?.users.get(String(v)) ?? null;
    if (d.type === 'ref') return names?.refs.get(String(v)) ?? null;
    if (d.type === 'file') return `${(v as string[]).length} tệp`;
    return v;
  },
}));

/** Trường nhập được từ Excel: không nhạy cảm với người không có quyền, người nhập được sửa, không phải tệp/liên kết/công thức. */
export const importable = (defs: CustomFieldDef[], access?: DataAccess) => defs.filter((d) => !['file', 'ref', 'formula'].includes(d.type) && (!access || canEditField(d, access)));

/** Ghi chú cách nhập cho trang Hướng dẫn. */
export function customGuide(d: CustomFieldDef): string {
  const lim = [d.min != null ? `từ ${d.min}` : '', d.max != null ? `đến ${d.max}` : '', d.maxLength ? `tối đa ${d.maxLength} ký tự` : ''].filter(Boolean).join(', ');
  const base = ({
    text: 'Chữ', textarea: 'Đoạn văn', number: 'Số', money: 'Số tiền (đồng), ví dụ 3500000000 hoặc 3.500.000.000', percent: 'Số phần trăm, ví dụ 2,5',
    date: 'Ngày dd/mm/yyyy', boolean: 'Có/Không', phone: 'Số điện thoại', email: 'Email', url: 'Đường link',
    user: 'Email đăng nhập hoặc họ tên nhân viên', select: `Một trong: ${d.options.join(', ')}`, multiselect: `Một hoặc nhiều (cách nhau dấu phẩy): ${d.options.join(', ')}`,
  } as Record<string, string>)[d.type] ?? CUSTOM_TYPE_LABEL[d.type];
  return [base, lim, d.help ?? ''].filter(Boolean).join('. ');
}

/** Giá trị một ô Excel → giá trị trường (nhân viên nhận email hoặc họ tên). */
export function cellToCustom(d: CustomFieldDef, v: unknown, users: { id: string; email: string; full_name: string }[]) {
  if (d.type !== 'user') return coerceCustomValue(d, v);
  const s = String(v).trim().toLowerCase();
  const u = users.find((x) => x.email.toLowerCase() === s) ?? users.find((x) => x.full_name.toLowerCase() === s);
  if (!u) throw invalid(`Trường "${d.label}": không có nhân viên "${String(v)}"`);
  return u.id;
}

/** Tải sẵn tên nhân viên và bản ghi liên kết cho các dòng sẽ xuất. */
async function namesFor(tx: Tx, defs: CustomFieldDef[], rows: Record<string, any>[]): Promise<Names> {
  const users = new Map((await tx.selectFrom('users').select(['id', 'full_name']).execute()).map((u) => [u.id, u.full_name]));
  const refs = new Map<string, string>();
  for (const d of defs.filter((x) => x.type === 'ref' && x.refEntity)) {
    const ids = rows.map((r) => (r.custom ?? {})[d.key]).filter((x): x is string => typeof x === 'string');
    for (const [k, v] of await refTitles(tx, d.refEntity!, ids)) refs.set(k, v);
  }
  return { users, refs };
}

export function styleHeader(ws: ExcelJS.Worksheet) {
  const h = ws.getRow(1);
  h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
  h.alignment = { vertical: 'middle' };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

export async function toBuffer(wb: ExcelJS.Workbook) { return Buffer.from(await wb.xlsx.writeBuffer()); }

/** Xuất khách hàng theo đúng bộ lọc/tìm kiếm/sắp xếp đang xem, trong phạm vi dữ liệu của người xuất. */
export async function exportContacts(tx: Tx, query: ListQuery, filter: z.infer<typeof ContactFilter>, access?: DataAccess, userId?: string) {
  // Trường nhạy cảm (Q4) không bao giờ ra file Excel, kể cả người có quyền xem
  const defs = (await listCustomFields(tx, 'contact')).filter((d) => !d.sensitive && canViewField(d, access));
  const names: Names = { users: new Map(), refs: new Map() };
  const cols = [...BASE_COLS, ...customCols(defs, names), { header: 'Ngày tạo', key: 'createdAt', width: 18, get: (r: any) => new Date(r.created_at) }];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Agentic CRM';
  const ws = wb.addWorksheet('Khách hàng');
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  styleHeader(ws);
  const owners = new Map((await tx.selectFrom('users').select(['id', 'email']).execute()).map((u) => [u.id, u.email]));
  const pageSize = 1000;
  let total = 0;
  for (let page = 1; total < EXPORT_MAX_ROWS; page++) {
    const p = await listContacts(tx, { ...query, page, pageSize }, filter, access, userId);
    const n = await namesFor(tx, defs, p.items);
    for (const [k, v] of n.users) names.users.set(k, v);
    for (const [k, v] of n.refs) names.refs.set(k, v);
    for (const r of p.items) ws.addRow(cols.map((c) => c.get({ ...r, owner_email: r.owner_id ? owners.get(r.owner_id as string) : null })));
    total += p.items.length;
    if (p.items.length < pageSize) break;
  }
  ws.getColumn('createdAt').numFmt = 'dd/mm/yyyy hh:mm';
  for (const c of cols) if (c.custom?.type === 'date') ws.getColumn(c.key).numFmt = 'dd/mm/yyyy';
  return { buffer: await toBuffer(wb), rows: total, truncated: total >= EXPORT_MAX_ROWS };
}

/** Tệp mẫu để nhập: đúng tiêu đề cột (kể cả trường tùy biến), một dòng ví dụ và trang hướng dẫn. */
export async function contactImportTemplate(tx: Tx, access?: DataAccess) {
  const defs = importable(await listCustomFields(tx, 'contact'), access);
  const cols = [...BASE_COLS, ...customCols(defs)];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Khách hàng');
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  styleHeader(ws);
  // Không để dòng ví dụ ở trang dữ liệu: nhập nhầm sẽ sửa khách thật trùng SĐT. Ví dụ nằm ở trang Hướng dẫn.
  const guide = wb.addWorksheet('Hướng dẫn');
  guide.columns = [{ header: 'Cột', width: 26 }, { header: 'Bắt buộc', width: 10 }, { header: 'Ghi chú', width: 80 }];
  styleHeader(guide);
  guide.addRows([
    ['Họ tên', 'Có', 'Tên khách'],
    ['Số điện thoại', '', 'Dùng để nhận ra khách đã có (cùng SĐT thì cập nhật, không tạo trùng)'],
    ['Email', '', 'Dùng để nhận ra khách đã có khi không có SĐT'],
    ['Nhãn', '', 'Nhiều nhãn cách nhau bằng dấu phẩy'],
    ['Email người phụ trách', '', 'Email đăng nhập của nhân viên phụ trách; bỏ trống thì giữ nguyên/người nhập'],
    ...defs.map((d) => [d.label, d.required ? 'Có' : '', customGuide(d)]),
    [],
    ['Ví dụ một dòng', '', 'Nguyễn Văn An | 0912345678 | an@vidu.vn | vip, quen | (bỏ trống)'],
    ['Mỗi lần nhập tối đa', '', `${IMPORT_MAX_ROWS.toLocaleString('vi-VN')} dòng. Hệ thống kiểm tra trước, anh/chị xem lại rồi mới ghi.`],
  ]);
  return toBuffer(wb);
}

export const norm = (s: string) => removeVietnameseTones(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function cellValue(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('text' in v && typeof v.text === 'string') return v.text; // hyperlink
    if ('richText' in v) return v.richText.map((t) => t.text).join('');
    if ('result' in v) return v.result ?? null; // công thức
    return null;
  }
  return v;
}

export interface ImportRowResult { row: number; action: 'create' | 'update' | 'error'; fullName?: string; phone?: string | null; message?: string }
export interface ImportResult { total: number; created: number; updated: number; errors: number; rows: ImportRowResult[]; dryRun: boolean }

/**
 * Nhập khách từ Excel. `dryRun` chỉ kiểm tra và cho biết dòng nào tạo mới, dòng nào cập nhật, dòng nào lỗi.
 * Khách đã có (trùng SĐT, nếu không có SĐT thì trùng email) được cập nhật các ô có giá trị, không tạo trùng.
 * Dòng lỗi bị bỏ qua, không làm hỏng cả lần nhập.
 */
export const ImportConsent = z.object({
  /** Kênh khách đã đồng ý nhận quảng cáo; trống = "Chưa rõ" (mặc định, không nhắn quảng cáo được) */
  channels: z.array(z.enum(CONSENT_CHANNELS)).min(1),
  /** Bằng chứng chung cho cả tệp, ví dụ "Phiếu đăng ký thành viên có ô đồng ý, lưu tại cửa hàng" */
  evidenceNote: z.string().trim().min(5, 'Mô tả bằng chứng khách đã đồng ý').max(500),
});

export async function importContacts(tx: Tx, tenantId: string, file: Buffer, actor: Actor, opts: { dryRun: boolean; access?: DataAccess; branchId?: string | null; consent?: z.infer<typeof ImportConsent>; leadSource?: string }): Promise<ImportResult> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(file as any); } catch { throw invalid('Không đọc được tệp; hãy dùng tệp .xlsx (Excel)'); }
  const ws = wb.worksheets[0];
  if (!ws || ws.rowCount < 2) throw invalid('Tệp không có dữ liệu');
  if (ws.rowCount - 1 > IMPORT_MAX_ROWS) throw invalid(`Tệp có ${ws.rowCount - 1} dòng, tối đa ${IMPORT_MAX_ROWS} dòng mỗi lần`);

  const defs = importable(await listCustomFields(tx, 'contact'), opts.access);
  const cols = [...BASE_COLS, ...customCols(defs)];
  const byHeader = new Map(cols.map((c) => [norm(c.header), c]));
  const colOf = new Map<number, Col>();
  ws.getRow(1).eachCell((cell, i) => { const c = byHeader.get(norm(String(cellValue(cell.value) ?? ''))); if (c) colOf.set(i, c); });
  if (![...colOf.values()].some((c) => c.key === 'fullName')) throw invalid('Thiếu cột "Họ tên". Hãy tải tệp mẫu để đúng tiêu đề cột');

  const users = await tx.selectFrom('users').select(['id', 'email', 'full_name']).execute();
  const userByEmail = new Map(users.map((u) => [u.email.toLowerCase(), u.id]));
  const seen = new Map<string, string>(); // SĐT/email trong tệp → id khách đã tạo ở dòng trước
  const result: ImportResult = { total: 0, created: 0, updated: 0, errors: 0, rows: [], dryRun: opts.dryRun };
  // Đồng ý chung cho cả tệp (M2-04): ghi kèm bằng chứng, nguồn "import"
  const importConsent = async (contactId: string) => {
    if (!opts.consent) return;
    for (const channel of opts.consent.channels) await recordConsent(tx, tenantId, {
      contactId, channel, purpose: 'marketing', granted: true, source: 'import', evidence: { note: opts.consent.evidenceNote }, recordedBy: actor.type === 'user' ? actor.id : null,
    });
  };

  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const raw: Record<string, unknown> = {};
    for (const [i, c] of colOf) raw[c.key] = cellValue(row.getCell(i).value);
    if (Object.values(raw).every((v) => v === null || v === '')) continue;
    result.total++;
    const str = (k: string) => { const v = raw[k]; return v === null || v === undefined ? '' : String(v).trim(); };
    const out: ImportRowResult = { row: r, action: 'error', fullName: str('fullName') };
    try {
      const fullName = str('fullName');
      if (!fullName) throw invalid('Thiếu họ tên');
      const phoneRaw = str('phone');
      const phone = phoneRaw ? normalizeVnPhone(phoneRaw) : null;
      if (phoneRaw && !phone) throw invalid(`Số điện thoại "${phoneRaw}" không hợp lệ`);
      out.phone = phone;
      const email = str('email').toLowerCase() || null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid(`Email "${email}" không hợp lệ`);
      const tags = str('tags') ? [...new Set(str('tags').split(/[,;]/).map((t) => t.trim()).filter(Boolean))] : undefined;
      const ownerEmail = str('ownerEmail').toLowerCase();
      const ownerId = ownerEmail ? userByEmail.get(ownerEmail) : undefined;
      if (ownerEmail && !ownerId) throw invalid(`Không có nhân viên với email ${ownerEmail}`);
      const custom: Record<string, unknown> = {};
      for (const c of cols) if (c.custom && raw[c.key] !== undefined && raw[c.key] !== null && raw[c.key] !== '') custom[c.custom.key] = cellToCustom(c.custom, raw[c.key], users);

      const key = phone ?? email;
      let existingId = key ? seen.get(key) : undefined;
      if (!existingId && (phone || email)) {
        const found = await tx.selectFrom('contacts').select('id').where('deleted_at', 'is', null)
          .where((eb) => phone ? eb('phone', '=', phone) : eb('email', '=', email!)).executeTakeFirst();
        if (found) {
          const visible = await tx.selectFrom('contacts').select('id').where('id', '=', found.id).where(contactScope(opts.access)).executeTakeFirst();
          if (!visible) throw invalid('Khách đã có trong hệ thống nhưng ngoài phạm vi dữ liệu của bạn');
          existingId = found.id;
        }
      }
      if (existingId) {
        out.action = 'update';
        if (!opts.dryRun) {
          await updateContact(tx, tenantId, existingId, {
            fullName, ...(phone ? { phone } : {}), ...(email ? { email } : {}), ...(tags ? { tags } : {}), ...(ownerId ? { ownerId } : {}),
            ...(Object.keys(custom).length ? { custom } : {}),
          }, actor, opts.access);
          await importConsent(existingId);
          // Nhập danh sách lead (LP-01): mỗi khách thành một lead, khách đang có lead mở thì gộp
          if (opts.leadSource) await captureLead(tx, tenantId, { contactId: existingId, source: opts.leadSource, ownerId: ownerId ?? undefined }, actor, { branchId: opts.branchId });
        }
        result.updated++;
      } else {
        const missing = defs.filter((d) => d.required && custom[d.key] === undefined);
        if (missing.length) throw invalid(`Thiếu trường bắt buộc: ${missing.map((d) => d.label).join(', ')}`);
        out.action = 'create';
        if (!opts.dryRun) {
          const c = await createContact(tx, tenantId, { fullName, phone: phone ?? undefined, email: email ?? undefined, tags, custom }, actor, { branchId: opts.branchId, access: opts.access });
          if (ownerId) await tx.updateTable('contacts').set({ owner_id: ownerId }).where('id', '=', c.id).execute();
          await importConsent(c.id);
          if (opts.leadSource) await captureLead(tx, tenantId, { contactId: c.id, source: opts.leadSource, ownerId: ownerId ?? undefined }, actor, { branchId: opts.branchId });
          if (key) seen.set(key, c.id);
        } else if (key) seen.set(key, `new-${r}`);
        result.created++;
      }
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      out.action = 'error';
      out.message = e.message;
      result.errors++;
    }
    result.rows.push(out);
  }
  if (!result.total) throw invalid('Tệp không có dòng dữ liệu nào');
  return result;
}

// ===== Sản phẩm (M5) =====

const PRODUCT_COLS: { header: string; key: string; width: number; note: string; required?: boolean }[] = [
  { header: 'Mã SKU', key: 'sku', width: 16, required: true, note: 'Không dấu cách. Trùng mã đã có thì cập nhật sản phẩm đó' },
  { header: 'Tên sản phẩm', key: 'name', width: 36, required: true, note: 'Tên hiển thị trên đơn và cho AI tư vấn' },
  { header: 'Danh mục', key: 'category', width: 18, note: 'Chưa có thì hệ thống tạo mới' },
  { header: 'Đơn vị', key: 'unit', width: 10, note: 'Ví dụ: cái, hộp, thùng, kg. Bỏ trống = cái' },
  { header: 'Giá bán', key: 'price', width: 14, required: true, note: 'Số nguyên đồng, không có dấu chấm phẩy lạ' },
  { header: 'Giá vốn', key: 'cost', width: 14, note: 'Chỉ người quản lý sản phẩm thấy' },
  { header: 'Thuế VAT (%)', key: 'vat', width: 12, note: '0, 5, 8 hoặc 10. Bỏ trống = 0' },
  { header: 'Quản tồn', key: 'track', width: 10, note: 'Có/Không. Dịch vụ thì ghi Không. Bỏ trống = Có' },
  { header: 'Tồn đầu', key: 'opening', width: 10, note: 'Chỉ dùng khi tạo sản phẩm mới, nhập vào kho chi nhánh của người nhập. Sản phẩm đã có thì nhập kho ở trang sản phẩm' },
  { header: 'Đang bán', key: 'active', width: 10, note: 'Có/Không. Bỏ trống = Có' },
  { header: 'Mô tả', key: 'description', width: 40, note: 'Thông tin để AI tư vấn khách' },
];

export async function productImportTemplate(tx?: Tx, access?: DataAccess) {
  const defs = tx ? importable(await listCustomFields(tx, 'product'), access) : [];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sản phẩm');
  ws.columns = [...PRODUCT_COLS.map((c) => ({ header: c.header, key: c.key, width: c.width })), ...customCols(defs).map((c) => ({ header: c.header, key: c.key, width: c.width }))];
  styleHeader(ws);
  const guide = wb.addWorksheet('Hướng dẫn');
  guide.columns = [{ header: 'Cột', width: 18 }, { header: 'Bắt buộc', width: 10 }, { header: 'Ghi chú', width: 90 }];
  styleHeader(guide);
  guide.addRows([
    ...PRODUCT_COLS.map((c) => [c.header, c.required ? 'Có' : '', c.note]),
    ...defs.map((d) => [d.label, d.required ? 'Có' : '', customGuide(d)]),
    [],
    ['Ví dụ một dòng', '', 'KCN-02 | Kem chống nắng SPF50 50ml | Chăm sóc da | chai | 265000 | 140000 | 8 | Có | 80 | Có | Chống nắng phổ rộng'],
    ['Mỗi lần nhập tối đa', '', `${IMPORT_MAX_ROWS.toLocaleString('vi-VN')} dòng. Hệ thống kiểm tra trước, anh/chị xem lại rồi mới ghi.`],
  ]);
  return toBuffer(wb);
}

const yesNo = (v: string, dflt: boolean) => {
  if (!v) return dflt;
  const n = norm(v);
  if (['co', 'c', 'yes', 'y', 'true', '1', 'x'].includes(n)) return true;
  if (['khong', 'k', 'no', 'n', 'false', '0'].includes(n)) return false;
  throw invalid(`Giá trị "${v}" phải là Có hoặc Không`);
};
export const intOf = (v: unknown, label: string) => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[.,\s₫đ]/g, ''));
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) throw invalid(`${label} "${String(v)}" không phải số nguyên không âm`);
  return n;
};

/** Nhập sản phẩm từ Excel theo mã SKU: có thì cập nhật, chưa có thì tạo. `dryRun` chỉ kiểm tra. */
export async function importProducts(tx: Tx, tenantId: string, file: Buffer, actor: Actor, opts: { dryRun: boolean; branchId?: string | null; access?: DataAccess }): Promise<ImportResult> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(file as any); } catch { throw invalid('Không đọc được tệp; hãy dùng tệp .xlsx (Excel)'); }
  const ws = wb.worksheets[0];
  if (!ws || ws.rowCount < 2) throw invalid('Tệp không có dữ liệu');
  if (ws.rowCount - 1 > IMPORT_MAX_ROWS) throw invalid(`Tệp có ${ws.rowCount - 1} dòng, tối đa ${IMPORT_MAX_ROWS} dòng mỗi lần`);
  // Trường tùy chỉnh của sản phẩm: tự khớp cột theo nhãn trường (A4)
  const defs = importable(await listCustomFields(tx, 'product'), opts.access);
  const defByKey = new Map(defs.map((d) => [`custom.${d.key}`, d]));
  const users = await tx.selectFrom('users').select(['id', 'email', 'full_name']).execute();
  const byHeader = new Map([...PRODUCT_COLS.map((c) => [norm(c.header), c.key] as const), ...defs.map((d) => [norm(d.label), `custom.${d.key}`] as const)]);
  const colOf = new Map<number, string>();
  ws.getRow(1).eachCell((cell, i) => { const k = byHeader.get(norm(String(cellValue(cell.value) ?? ''))); if (k) colOf.set(i, k); });
  for (const k of ['sku', 'name', 'price']) if (![...colOf.values()].includes(k)) throw invalid(`Thiếu cột "${PRODUCT_COLS.find((c) => c.key === k)!.header}". Hãy tải tệp mẫu để đúng tiêu đề cột`);

  const cats = new Map((await tx.selectFrom('product_categories').select(['id', 'name']).execute()).map((c) => [norm(c.name), c.id as string]));
  const existing = new Map((await tx.selectFrom('products').select(['id', 'sku']).execute()).map((p) => [p.sku.toLowerCase(), p.id as string]));
  const seen = new Set<string>();
  const result: ImportResult = { total: 0, created: 0, updated: 0, errors: 0, rows: [], dryRun: opts.dryRun };

  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const raw: Record<string, unknown> = {};
    for (const [i, k] of colOf) raw[k] = cellValue(row.getCell(i).value);
    if (Object.values(raw).every((v) => v === null || v === '')) continue;
    result.total++;
    const str = (k: string) => { const v = raw[k]; return v === null || v === undefined ? '' : String(v).trim(); };
    const out: ImportRowResult = { row: r, action: 'error', fullName: str('name'), phone: str('sku') || null };
    try {
      const sku = str('sku');
      if (!sku) throw invalid('Thiếu mã SKU');
      if (seen.has(sku.toLowerCase())) throw invalid(`Mã SKU ${sku} lặp lại trong tệp`);
      seen.add(sku.toLowerCase());
      const catName = str('category');
      let categoryId: string | null | undefined;
      if (catName) {
        categoryId = cats.get(norm(catName));
        if (!categoryId) {
          if (opts.dryRun) categoryId = null; // tạo khi ghi thật
          else { const c = await saveCategory(tx, tenantId, null, { name: catName }, actor); categoryId = c.id; cats.set(norm(catName), c.id); }
        }
      }
      const fields = {
        sku, name: str('name') || undefined, priceVnd: intOf(raw.price, 'Giá bán'), costVnd: intOf(raw.cost, 'Giá vốn'),
        unit: str('unit') || undefined, vatRate: intOf(raw.vat, 'Thuế VAT'), description: str('description') || undefined,
        ...(str('track') ? { trackStock: yesNo(str('track'), true) } : {}), ...(str('active') ? { active: yesNo(str('active'), true) } : {}),
        ...(categoryId !== undefined && categoryId !== null ? { categoryId } : {}),
      };
      const custom: Record<string, unknown> = {};
      for (const [k, d] of defByKey) if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') custom[d.key] = cellToCustom(d, raw[k], users);
      const clean: Record<string, unknown> = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
      if (Object.keys(custom).length) clean.custom = custom;
      const id = existing.get(sku.toLowerCase());
      const zerr = (e: unknown) => e instanceof z.ZodError ? invalid(e.issues.map((i) => i.message).join('; ')) : e;
      if (id) {
        out.action = 'update';
        const parsed = UpdateProductInput.safeParse(clean);
        if (!parsed.success) throw zerr(parsed.error);
        if (!opts.dryRun) await updateProduct(tx, tenantId, id, parsed.data, actor, { access: opts.access });
        result.updated++;
      } else {
        if (!clean.name) throw invalid('Thiếu tên sản phẩm');
        if (clean.priceVnd === undefined) throw invalid('Thiếu giá bán');
        const opening = intOf(raw.opening, 'Tồn đầu');
        const parsed = CreateProductInput.safeParse({ ...clean, ...(opening ? { openingStock: opening } : {}) });
        if (!parsed.success) throw zerr(parsed.error);
        out.action = 'create';
        if (!opts.dryRun) {
          const p = await createProduct(tx, tenantId, parsed.data, actor, { branchId: opts.branchId, access: opts.access });
          existing.set(sku.toLowerCase(), p.id);
        }
        result.created++;
      }
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      out.action = 'error';
      out.message = e.message;
      result.errors++;
    }
    result.rows.push(out);
  }
  if (!result.total) throw invalid('Tệp không có dòng dữ liệu nào');
  return result;
}
