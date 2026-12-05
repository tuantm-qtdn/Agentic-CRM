import type { Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit } from './audit';
import { invalid, notFound } from './errors';
import { removeVietnameseTones } from './phone';

/**
 * M8 Kho kiến thức (US03): FAQ, chính sách đổi trả, bảng giá... để agent trả lời đúng thông tin của shop.
 * Tìm đoạn liên quan bằng từ khóa (bỏ dấu, đếm trùng) để chỉ đưa phần cần thiết vào prompt.
 * Tìm theo nghĩa (embedding) để giai đoạn sau, khi LLM gateway có cổng embed thật.
 */
export const KnowledgeKinds = ['faq', 'policy', 'price', 'product', 'other'] as const;
export type KnowledgeKind = (typeof KnowledgeKinds)[number];

/** Giới hạn để prompt không phình: tổng ký tự kiến thức đưa vào một lần gọi LLM. */
export const KNOWLEDGE_PROMPT_CHARS = 6000;
const MAX_DOC_CHARS = 50_000;
const MAX_FILE_CHARS = 200_000;

export const KnowledgeInput = z.object({
  title: z.string().trim().min(1, 'Nhập tiêu đề').max(200),
  content: z.string().trim().min(1, 'Nhập nội dung').max(MAX_DOC_CHARS, `Nội dung tối đa ${MAX_DOC_CHARS.toLocaleString('vi-VN')} ký tự, hãy tách thành nhiều mục`),
  kind: z.enum(KnowledgeKinds).default('other'),
  enabled: z.boolean().default(true),
});
export const UpdateKnowledgeInput = KnowledgeInput.partial();

export const KnowledgeFilter = z.object({
  q: z.string().trim().max(200).optional(),
  kind: z.enum(KnowledgeKinds).optional(),
});

export async function listKnowledge(tx: Tx, f: z.infer<typeof KnowledgeFilter> = {}) {
  let q = tx.selectFrom('knowledge_docs').selectAll();
  if (f.kind) q = q.where('kind', '=', f.kind);
  const rows = await q.orderBy('updated_at', 'desc').limit(500).execute();
  const needle = f.q ? norm(f.q) : '';
  return rows
    .filter((r) => !needle || norm(`${r.title} ${r.content}`).includes(needle))
    .map((r) => ({ ...r, chars: r.content.length }));
}

export async function getKnowledge(tx: Tx, id: string) {
  const r = await tx.selectFrom('knowledge_docs').selectAll().where('id', '=', id).executeTakeFirst();
  if (!r) throw notFound('mục kiến thức');
  return r;
}

export async function createKnowledge(tx: Tx, tenantId: string, raw: unknown, actor: Actor, fileName?: string) {
  const b = KnowledgeInput.parse(raw);
  const row = await tx.insertInto('knowledge_docs').values({
    tenant_id: tenantId, id: newId(), title: b.title, content: b.content, kind: b.kind, enabled: b.enabled, file_name: fileName ?? null, updated_by: actor.type === 'user' ? actor.id : null,
  }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'knowledge.create', 'knowledge_docs', row.id, null, { title: row.title, kind: row.kind, chars: row.content.length });
  return row;
}

export async function updateKnowledge(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const b = UpdateKnowledgeInput.parse(raw);
  const before = await getKnowledge(tx, id);
  const after = await tx.updateTable('knowledge_docs').set({
    ...(b.title !== undefined && { title: b.title }), ...(b.content !== undefined && { content: b.content }),
    ...(b.kind !== undefined && { kind: b.kind }), ...(b.enabled !== undefined && { enabled: b.enabled }),
    // Đã sửa thì không còn là nội dung mẫu của gói ngành
    ...((b.title !== undefined || b.content !== undefined) && { is_template: false }),
    updated_at: new Date(), updated_by: actor.type === 'user' ? actor.id : null,
  }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'knowledge.update', 'knowledge_docs', id,
    { title: before.title, kind: before.kind, enabled: before.enabled, chars: before.content.length },
    { title: after.title, kind: after.kind, enabled: after.enabled, chars: after.content.length });
  return after;
}

export async function deleteKnowledge(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const before = await getKnowledge(tx, id);
  await tx.deleteFrom('knowledge_docs').where('id', '=', id).execute();
  // Giữ nội dung trong nhật ký để khôi phục khi xóa nhầm
  await audit(tx, tenantId, actor, 'knowledge.delete', 'knowledge_docs', id, { title: before.title, kind: before.kind, content: before.content }, null);
  return { ok: true };
}

/** Định dạng tệp đọc được ngay. PDF, Word cần dịch vụ trích văn bản (chưa kết nối). */
export const KNOWLEDGE_FILE_TYPES = ['.txt', '.md', '.csv'] as const;

export interface ParsedDoc { title: string; content: string }

/**
 * Tách tệp thành các mục kiến thức:
 * - .md: mỗi tiêu đề `#`/`##` là một mục (không có tiêu đề thì cả tệp là một mục);
 * - .csv (bảng giá): một mục, mỗi dòng thành "Cột: giá trị; ...";
 * - .txt: một mục.
 */
export function parseKnowledgeFile(fileName: string, text: string): ParsedDoc[] {
  const ext = (fileName.match(/\.[^.]+$/)?.[0] ?? '').toLowerCase();
  if (!(KNOWLEDGE_FILE_TYPES as readonly string[]).includes(ext)) {
    throw invalid(`Chưa đọc được tệp ${ext || 'không có đuôi'}. Hiện hỗ trợ ${KNOWLEDGE_FILE_TYPES.join(', ')}; với PDF hoặc Word hãy dán nội dung vào ô soạn thảo.`);
  }
  const clean = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim();
  if (!clean) throw invalid('Tệp trống');
  if (clean.length > MAX_FILE_CHARS) throw invalid(`Tệp quá dài (tối đa ${MAX_FILE_CHARS.toLocaleString('vi-VN')} ký tự)`);
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 200) || 'Tài liệu';

  if (ext === '.csv') return [{ title: base, content: csvToText(clean) }];
  if (ext === '.md') {
    const parts: ParsedDoc[] = [];
    let title = '', buf: string[] = [];
    const flush = () => {
      const content = buf.join('\n').trim();
      if (content) parts.push({ title: (title || base).slice(0, 200), content });
      buf = [];
    };
    for (const line of clean.split('\n')) {
      const h = line.match(/^#{1,2}\s+(.+)$/);
      if (h) { flush(); title = h[1]!.trim(); } else buf.push(line);
    }
    flush();
    return splitLong(parts.length ? parts : [{ title: base, content: clean }]);
  }
  return splitLong([{ title: base, content: clean }]);
}

/** Mục quá dài thì chia thành "Phần 1, 2..." theo đoạn để vừa giới hạn một mục. */
function splitLong(docs: ParsedDoc[]): ParsedDoc[] {
  const out: ParsedDoc[] = [];
  for (const d of docs) {
    if (d.content.length <= MAX_DOC_CHARS) { out.push(d); continue; }
    const paras = d.content.split(/\n{2,}/);
    let buf = '', n = 1;
    for (const p of paras) {
      if (buf && buf.length + p.length + 2 > MAX_DOC_CHARS) { out.push({ title: `${d.title} (phần ${n++})`, content: buf }); buf = ''; }
      buf = buf ? `${buf}\n\n${p.slice(0, MAX_DOC_CHARS)}` : p.slice(0, MAX_DOC_CHARS);
    }
    if (buf) out.push({ title: n > 1 ? `${d.title} (phần ${n})` : d.title, content: buf });
  }
  return out;
}

function csvToText(csv: string): string {
  const rows = csv.split('\n').filter((l) => l.trim()).map(splitCsvLine);
  const [head, ...body] = rows;
  if (!head || !body.length) return csv;
  return body.map((r) => head.map((h, i) => (r[i] ?? '').trim() ? `${h.trim()}: ${r[i]!.trim()}` : '').filter(Boolean).join('; ')).join('\n');
}

function splitCsvLine(line: string): string[] {
  const sep = line.includes(';') && !line.includes(',') ? ';' : ',';
  const out: string[] = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === sep && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export const ImportKnowledgeInput = z.object({
  fileName: z.string().trim().min(1).max(200),
  text: z.string().max(MAX_FILE_CHARS * 2),
  kind: z.enum(KnowledgeKinds).default('other'),
});

/** Tải tệp lên kho kiến thức: tách thành các mục và lưu. Trả về các mục đã tạo. */
export async function importKnowledgeFile(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const b = ImportKnowledgeInput.parse(raw);
  const docs = parseKnowledgeFile(b.fileName, b.text);
  if (docs.length > 100) throw invalid('Tệp có quá nhiều mục (tối đa 100), hãy tách nhỏ');
  const created = [];
  for (const d of docs) created.push(await createKnowledge(tx, tenantId, { ...d, kind: b.kind }, actor, b.fileName));
  return { created: created.length, items: created };
}

// ===== Tìm đoạn kiến thức liên quan =====

const STOP = new Set(['la', 'va', 'cua', 'co', 'khong', 'cho', 'toi', 'em', 'anh', 'chi', 'ban', 'minh', 'shop', 'a', 'ah', 'ak', 'nhe', 'nha', 'voi', 'thi', 'mot', 'cac', 'nhung', 'duoc', 'den', 'tu', 'trong', 'nay', 'do', 'ma', 'hoi', 'oi', 'vay', 'sao', 'nao', 'gi', 'the', 'ko', 'k', 'dc', 'j', 'r', 'roi', 'bao', 'nhieu', 'can']);

function norm(s: string): string {
  return removeVietnameseTones(s).toLowerCase();
}

function tokens(s: string): string[] {
  return norm(s).split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !STOP.has(t));
}

export interface KnowledgeChunk { title: string; text: string; score: number; docId: string; kind: string }

/** Chia mục kiến thức thành đoạn ~800 ký tự theo đoạn văn để chọn phần liên quan. */
function chunksOf(doc: { id: string; title: string; content: string; kind: string }): Omit<KnowledgeChunk, 'score'>[] {
  const paras = doc.content.split(/\n{2,}|\n(?=\s*(?:[-*•]|\d+[.)]|Hỏi|Q:))/).map((p) => p.trim()).filter(Boolean);
  const out: Omit<KnowledgeChunk, 'score'>[] = [];
  let buf = '';
  for (const p of paras) {
    if (buf && buf.length + p.length > 800) { out.push({ docId: doc.id, title: doc.title, text: buf, kind: doc.kind }); buf = ''; }
    buf = buf ? `${buf}\n${p}` : p;
  }
  if (buf) out.push({ docId: doc.id, title: doc.title, text: buf, kind: doc.kind });
  return out;
}

/**
 * Xếp hạng đoạn theo câu hỏi: đếm từ khóa trùng (tiêu đề nặng gấp 3), cộng thêm khi trùng cụm hai từ liền nhau.
 * Không có câu hỏi hoặc không đoạn nào khớp thì lấy FAQ, chính sách trước cho đủ ngân sách ký tự.
 */
export function rankKnowledge(docs: { id: string; title: string; content: string; kind: string }[], query: string, maxChars = KNOWLEDGE_PROMPT_CHARS): KnowledgeChunk[] {
  const q = tokens(query);
  const qset = new Set(q);
  const bigrams = new Set(q.slice(1).map((t, i) => `${q[i]} ${t}`));
  const scored: KnowledgeChunk[] = [];
  for (const d of docs) {
    const titleToks = new Set(tokens(d.title));
    for (const c of chunksOf(d)) {
      const toks = tokens(c.text);
      let score = 0;
      for (const t of qset) {
        if (titleToks.has(t)) score += 3;
        const n = toks.filter((x) => x === t).length;
        score += Math.min(n, 3);
      }
      for (let i = 1; i < toks.length; i++) if (bigrams.has(`${toks[i - 1]} ${toks[i]}`)) score += 2;
      scored.push({ ...c, score });
    }
  }
  const order: Record<string, number> = { faq: 0, policy: 1, price: 2, product: 3, other: 4 };
  const matched = scored.filter((c) => c.score > 0).sort((a, b) => b.score - a.score);
  const pool = matched.length ? matched : scored.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  const out: KnowledgeChunk[] = [];
  let used = 0;
  for (const c of pool) {
    const len = c.title.length + c.text.length + 2;
    if (used + len > maxChars) { if (out.length) continue; out.push({ ...c, text: c.text.slice(0, maxChars - c.title.length - 2) }); break; }
    out.push(c);
    used += len;
  }
  return out;
}

/** Kiến thức đưa vào prompt: các đoạn liên quan nhất tới câu hỏi, đã bật, dạng "Tiêu đề: nội dung". */
export async function knowledgeFor(tx: Tx, query: string, maxChars = KNOWLEDGE_PROMPT_CHARS): Promise<string[]> {
  const docs = await tx.selectFrom('knowledge_docs').select(['id', 'title', 'content', 'kind']).where('enabled', '=', true).limit(500).execute();
  return rankKnowledge(docs, query, maxChars).map((c) => `${c.title}: ${c.text}`);
}
