import type { Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import Docxtemplater from 'docxtemplater';
import PDFDocument from 'pdfkit';
import PizZip from 'pizzip';
import { z } from 'zod';
import { addAttachment, readAttachment, type FileStore } from './attachments';
import { audit } from './audit';
import { listCustomFields } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { getCommerceSettings } from './products';
import { vnToday } from './quotes';
import { getTransaction } from './re-transactions';
import type { DataAccess } from './scope';

/**
 * Hợp đồng mẫu (BĐS 4, B3): chủ sàn tải mẫu Word (.docx) có biến dạng {{nguoi_mua.ho_ten}}, {{can.ma}}, {{gia.tong}},
 * {{lich_thanh_toan}}. Hệ thống điền dữ liệu của giao dịch (giá từ DB), xuất Word hoặc PDF và lưu vào giấy tờ giao dịch.
 * Mình không soạn sẵn văn bản pháp lý: mẫu ví dụ chỉ để minh hoạ cách đặt biến.
 */

export const CONTRACT_VARIABLES: { key: string; label: string; example: string }[] = [
  { key: 'ma_giao_dich', label: 'Mã giao dịch', example: 'GD261206ABCDE' },
  { key: 'ngay_ky', label: 'Ngày lập (hôm nay)', example: '06/12/2026' },
  { key: 'nguoi_mua.ho_ten', label: 'Họ tên người mua', example: 'Nguyễn Văn An' },
  { key: 'nguoi_mua.sdt', label: 'Số điện thoại người mua', example: '0901234567' },
  { key: 'nguoi_mua.email', label: 'Email người mua', example: 'an@example.com' },
  { key: 'nguoi_mua.cccd', label: 'Số CCCD người mua (trường nhạy cảm, chỉ điền khi người lập được xem)', example: '079090001234' },
  { key: 'nguoi_mua.ngay_cap_cccd', label: 'Ngày cấp CCCD', example: '01/01/2021' },
  { key: 'nguoi_mua.dia_chi', label: 'Địa chỉ thường trú', example: '12 Lê Lợi, Q.1, TP.HCM' },
  { key: 'dong_so_huu_text', label: 'Người đồng sở hữu (mỗi người một dòng)', example: 'Trần Thị Bình, vợ, CCCD 0790...' },
  { key: '#dong_so_huu ... /dong_so_huu', label: 'Lặp người đồng sở hữu: ho_ten, sdt, cccd, quan_he', example: '{{#dong_so_huu}}{{ho_ten}}{{/dong_so_huu}}' },
  { key: 'can.ma', label: 'Mã căn', example: 'SG-A-1205' },
  { key: 'can.ten', label: 'Tên căn', example: 'Căn A-12.05' },
  { key: 'can.block', label: 'Block, toà', example: 'A' },
  { key: 'can.tang', label: 'Tầng', example: '12' },
  { key: 'can.loai', label: 'Loại căn', example: '2PN' },
  { key: 'can.dien_tich_thong_thuy', label: 'Diện tích thông thủy (m²)', example: '68,5' },
  { key: 'can.dien_tich_tim_tuong', label: 'Diện tích tim tường (m²)', example: '74,2' },
  { key: 'can.huong', label: 'Hướng ban công', example: 'Đông Nam' },
  { key: 'du_an.ten', label: 'Tên dự án', example: 'Sky Garden' },
  { key: 'du_an.chu_dau_tu', label: 'Chủ đầu tư', example: 'Công ty CP ABC' },
  { key: 'du_an.vi_tri', label: 'Vị trí dự án', example: 'TP. Thủ Đức' },
  { key: 'du_an.phap_ly', label: 'Pháp lý', example: 'Đã có giấy phép xây dựng' },
  { key: 'gia.niem_yet', label: 'Giá niêm yết (₫)', example: '3.500.000.000' },
  { key: 'gia.chiet_khau', label: 'Tổng chiết khấu (₫)', example: '280.000.000' },
  { key: 'gia.tong', label: 'Giá trị hợp đồng sau chiết khấu (₫)', example: '3.220.000.000' },
  { key: 'gia.tong_bang_chu', label: 'Giá trị hợp đồng bằng chữ', example: 'Ba tỷ hai trăm hai mươi triệu đồng' },
  { key: 'gia.kpbt', label: 'Kinh phí bảo trì (₫)', example: '64.400.000' },
  { key: 'coc.so_tien', label: 'Tiền đặt cọc (₫)', example: '100.000.000' },
  { key: 'coc.bang_chu', label: 'Tiền đặt cọc bằng chữ', example: 'Một trăm triệu đồng' },
  { key: 'booking.so_tien', label: 'Tiền booking (₫)', example: '50.000.000' },
  { key: 'da_thanh_toan', label: 'Khách đã thanh toán (₫)', example: '150.000.000' },
  { key: 'con_lai', label: 'Còn phải thanh toán (₫)', example: '3.070.000.000' },
  { key: 'phuong_an', label: 'Phương án thanh toán', example: 'Thanh toán chuẩn theo tiến độ' },
  { key: 'lich_thanh_toan', label: 'Lịch thanh toán (mỗi đợt một dòng)', example: 'Đợt 1: 100.000.000 ₫, ngày 06/12/2026' },
  { key: '#cac_dot ... /cac_dot', label: 'Lặp các đợt (dùng trong dòng bảng): dot, noi_dung, ty_le, so_tien, han', example: '{{#cac_dot}}{{dot}}…{{/cac_dot}}' },
  { key: 'nhan_vien.ho_ten', label: 'Nhân viên phụ trách', example: 'Lê Minh' },
  { key: 'nhan_vien.sdt', label: 'SĐT nhân viên phụ trách', example: '0912345678' },
  { key: 'cua_hang.ten', label: 'Tên sàn, cửa hàng', example: 'Sàn BĐS Minh Phát' },
  { key: 'cua_hang.dia_chi', label: 'Địa chỉ sàn', example: '' },
  { key: 'cua_hang.sdt', label: 'Điện thoại sàn', example: '' },
  { key: 'cua_hang.mst', label: 'Mã số thuế sàn', example: '' },
  { key: 'truong.<mã trường>', label: 'Trường tùy chỉnh của giao dịch theo mã, ví dụ {{truong.so_hd_coc}}', example: '' },
];
const KNOWN_ROOTS = new Set(['ma_giao_dich', 'ngay_ky', 'nguoi_mua', 'dong_so_huu_text', 'dong_so_huu', 'can', 'du_an', 'gia', 'coc', 'booking', 'da_thanh_toan', 'con_lai',
  'phuong_an', 'lich_thanh_toan', 'cac_dot', 'nhan_vien', 'cua_hang', 'truong', 'ho_ten', 'sdt', 'cccd', 'quan_he', 'dot', 'noi_dung', 'ty_le', 'so_tien', 'han']);

// ---------- Số tiền bằng chữ ----------

const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
function readTriple(n: number, full: boolean): string {
  const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), u = n % 10;
  const out: string[] = [];
  if (h || full) out.push(`${DIGITS[h]} trăm`);
  if (t === 0) { if (u && (h || full)) out.push('lẻ'); }
  else if (t === 1) out.push('mười');
  else out.push(`${DIGITS[t]} mươi`);
  if (u) {
    if (u === 1 && t > 1) out.push('mốt');
    else if (u === 5 && t > 0) out.push('lăm');
    else if (u === 4 && t > 1) out.push('tư');
    else out.push(DIGITS[u]!);
  }
  return out.join(' ');
}

/** Đọc số tiền thành chữ tiếng Việt: 3220000000 → "Ba tỷ hai trăm hai mươi triệu đồng" */
export function vnMoneyWords(amount: number): string {
  let n = Math.round(Math.abs(amount));
  if (n === 0) return 'Không đồng';
  const UNITS = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ'];
  const groups: number[] = [];
  while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000); }
  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i]!;
    if (!g) continue;
    parts.push(`${readTriple(g, parts.length > 0)}${UNITS[i] ? ` ${UNITS[i]}` : ''}`);
  }
  const s = parts.join(' ');
  return `${amount < 0 ? 'Âm ' : ''}${s.charAt(0).toUpperCase()}${s.slice(1)} đồng`;
}

// ---------- Dữ liệu điền ----------

const money = (n: number) => new Intl.NumberFormat('vi-VN').format(Math.round(n));
const dmy = (d: string | null | undefined) => (d ? d.replace(/^(\d{4})-(\d\d)-(\d\d).*$/, '$3/$2/$1') : '');

function fieldText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(fieldText).join(', ');
  if (typeof v === 'boolean') return v ? 'Có' : 'Không';
  if (typeof v === 'number') return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(v);
  if (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v)) return dmy(v);
  if (typeof v === 'object') return '';
  return String(v);
}

/** Dữ liệu điền vào mẫu từ giao dịch (giá, tiền lấy từ DB). Trường nhạy cảm chỉ có khi người lập được xem. */
export async function contractData(tx: Tx, txnId: string, access?: DataAccess) {
  const t = await getTransaction(tx, txnId, access);
  const p = await tx.selectFrom('products').select(['custom', 'sku', 'name', 'floor']).where('id', '=', t.product_id).executeTakeFirstOrThrow();
  const pj = await tx.selectFrom('re_projects').select(['name', 'developer', 'location', 'legal_status']).where('id', '=', t.project_id).executeTakeFirst();
  const c = await tx.selectFrom('contacts').select(['full_name', 'phone', 'email', 'custom']).where('id', '=', t.contact_id).executeTakeFirstOrThrow();
  const owner = t.owner_id ? await tx.selectFrom('users').select(['full_name', 'phone']).where('id', '=', t.owner_id).executeTakeFirst() : null;
  const tenant = await tx.selectFrom('tenants').select('name').executeTakeFirst();
  const s = await getCommerceSettings(tx);
  const pc = (p.custom ?? {}) as Record<string, unknown>;
  const tc = (t.custom ?? {}) as Record<string, unknown>;
  // Trường nhạy cảm bị che: customRedactor đã bỏ khỏi t.custom; khách thì che theo định nghĩa trường khách
  const contactDefs = await listCustomFields(tx, 'contact');
  const cc = Object.fromEntries(Object.entries((c.custom ?? {}) as Record<string, unknown>).filter(([k]) => {
    const d = contactDefs.find((x) => x.key === k);
    return d && (!d.sensitive || access?.sensitive);
  }));
  const pick = (...vals: unknown[]) => fieldText(vals.find((v) => v !== undefined && v !== null && v !== ''));
  const schedule = (t.price_sheet?.schedule ?? []) as { no: number; label: string; percent: number | null; amountVnd: number; dueDate: string | null; dueText: string }[];
  const cacDot = schedule.map((r) => ({ dot: String(r.no), noi_dung: r.label, ty_le: r.percent != null ? `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(r.percent)}%` : '', so_tien: money(r.amountVnd), han: r.dueDate ? dmy(r.dueDate) : r.dueText }));
  const coOwners = ((t.co_owners ?? []) as unknown as { name: string; phone: string | null; idNumber: string | null; relation: string | null }[])
    .map((o) => ({ ho_ten: o.name, sdt: o.phone ?? '', cccd: access?.sensitive ? o.idNumber ?? '' : '', quan_he: o.relation ?? '' }));
  const truong: Record<string, string> = {};
  for (const [k, v] of Object.entries(tc)) truong[k] = fieldText(v);
  return {
    ma_giao_dich: t.code,
    ngay_ky: dmy(vnToday()),
    nguoi_mua: {
      ho_ten: c.full_name, sdt: c.phone ?? '', email: c.email ?? '',
      cccd: pick(tc.cccd_nguoi_mua, cc.cccd, cc.so_cccd), ngay_cap_cccd: pick(tc.ngay_cap_cccd, cc.ngay_cap_cccd), dia_chi: pick(tc.dia_chi_thuong_tru, cc.dia_chi_thuong_tru, cc.dia_chi),
    },
    dong_so_huu: coOwners,
    dong_so_huu_text: coOwners.map((o) => [o.ho_ten, o.quan_he, o.cccd ? `CCCD ${o.cccd}` : '', o.sdt].filter(Boolean).join(', ')).join('\n'),
    can: {
      ma: p.sku, ten: p.name, block: t.block_name ?? '', tang: p.floor ?? '', loai: fieldText(pc.loai_can),
      dien_tich_thong_thuy: fieldText(pc.dt_thong_thuy), dien_tich_tim_tuong: fieldText(pc.dt_tim_tuong), huong: fieldText(pc.huong_ban_cong ?? pc.huong_cua),
    },
    du_an: { ten: pj?.name ?? '', chu_dau_tu: pj?.developer ?? '', vi_tri: pj?.location ?? '', phap_ly: pj?.legal_status ?? '' },
    gia: {
      niem_yet: money(t.price_vnd), chiet_khau: money(t.discount_vnd), tong: money(t.total_vnd), tong_bang_chu: vnMoneyWords(t.total_vnd),
      kpbt: money(t.price_sheet?.maintenanceVnd ?? 0),
    },
    coc: { so_tien: money(t.deposit_vnd), bang_chu: vnMoneyWords(t.deposit_vnd) },
    booking: { so_tien: money(t.booking_vnd) },
    da_thanh_toan: money(t.paid_vnd),
    con_lai: money(t.remaining_vnd),
    phuong_an: t.price_sheet?.plan?.name ?? '',
    lich_thanh_toan: cacDot.length ? cacDot.map((r) => `Đợt ${r.dot}: ${r.noi_dung}${r.ty_le ? ` (${r.ty_le})` : ''}, ${r.so_tien} ₫, ${r.han}`).join('\n') : 'Theo phương án thanh toán của chủ đầu tư',
    cac_dot: cacDot,
    nhan_vien: { ho_ten: owner?.full_name ?? '', sdt: owner?.phone ?? '' },
    cua_hang: { ten: tenant?.name ?? '', dia_chi: s.storeAddress, sdt: s.storePhone, mst: s.taxCode },
    truong,
  };
}

// ---------- Mẫu Word ----------

/** Biến dạng chấm (nguoi_mua.ho_ten); không có ở phạm vi hiện tại thì docxtemplater tự tìm ở phạm vi ngoài (trong vòng lặp). */
const dotParser = (tag: string) => {
  const path = tag.trim();
  return {
    get(scope: unknown) {
      if (path === '.' || path === 'this') return scope;
      let v: any = scope;
      for (const k of path.split('.')) { if (v === null || v === undefined) return undefined; v = v[k]; }
      return v;
    },
  };
};

function openTemplate(buf: Buffer) {
  let zip: PizZip;
  try { zip = new PizZip(buf); } catch { throw invalid('Tệp không phải Word .docx hợp lệ'); }
  if (!zip.file('word/document.xml')) throw invalid('Tệp không phải Word .docx (thiếu word/document.xml)');
  try {
    return new Docxtemplater(zip, { delimiters: { start: '{{', end: '}}' }, paragraphLoop: true, linebreaks: true, parser: dotParser, nullGetter: () => '' });
  } catch (e: any) {
    const errs = (e?.properties?.errors ?? []) as { properties?: { explanation?: string; xtag?: string } }[];
    const msg = errs.length ? errs.slice(0, 5).map((x) => x.properties?.explanation ?? x.properties?.xtag).filter(Boolean).join('; ') : e?.message;
    throw invalid(`Mẫu có biến viết sai: ${msg}`);
  }
}

/** Đọc các biến có trong mẫu; báo biến không nhận ra (gõ sai) để chủ sàn sửa trước khi dùng. */
export function inspectTemplate(buf: Buffer) {
  const doc = openTemplate(buf);
  const text = doc.getFullText();
  const vars = [...new Set([...text.matchAll(/\{\{\s*([#/^]?)\s*([^{}]+?)\s*\}\}/g)].map((m) => `${m[1] ?? ''}${m[2]!.trim()}`))];
  const unknown = vars.filter((v) => !KNOWN_ROOTS.has(v.replace(/^[#/^]/, '').split('.')[0]!));
  return { variables: vars, unknown };
}

export function renderContractDocx(template: Buffer, data: Record<string, unknown>): Buffer {
  const doc = openTemplate(template);
  try { doc.render(data); } catch (e: any) { throw invalid(`Không điền được mẫu: ${e?.message ?? e}`); }
  return doc.getZip().generate({ type: 'nodebuffer', compression: 'DEFLATE' }) as Buffer;
}

// ---------- PDF từ Word (bản in nhanh, định dạng cơ bản) ----------

const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf');
const FONT_BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSansCondensed-Bold.ttf');
const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

type Para = { kind: 'p'; text: string; bold: boolean; align: 'left' | 'center' | 'right' | 'justify'; size: number };
type Table = { kind: 'table'; rows: string[][] };

function paraOf(xml: string): Para {
  const runs = [...xml.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map((m) => m[0]);
  let text = '';
  let boldChars = 0, chars = 0;
  for (const r of runs) {
    const t = [...r.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)].map((m) => (m[0].startsWith('<w:tab') ? '\t' : m[0].startsWith('<w:br') ? '\n' : unxml(m[1] ?? ''))).join('');
    const bold = /<w:b\/>|<w:b w:val="(1|true|on)"\/>/.test(r);
    text += t; chars += t.length; if (bold) boldChars += t.length;
  }
  const jc = xml.match(/<w:jc w:val="(\w+)"/)?.[1];
  const sz = Number(xml.match(/<w:sz w:val="(\d+)"/)?.[1] ?? 22) / 2;
  const align = jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : jc === 'both' ? 'justify' : 'left';
  return { kind: 'p', text, bold: chars > 0 && boldChars / chars > 0.6, align, size: Math.min(Math.max(sz, 7), 20) };
}

/** Tách thân văn bản Word thành đoạn và bảng (bảng không lồng nhau). */
export function docxBlocks(buf: Buffer): (Para | Table)[] {
  const xml = new PizZip(buf).file('word/document.xml')!.asText();
  const body = xml.match(/<w:body>([\s\S]*)<\/w:body>/)?.[1] ?? '';
  const out: (Para | Table)[] = [];
  const re = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g;
  for (const m of body.matchAll(re)) {
    const x = m[0];
    if (x.startsWith('<w:tbl>')) {
      const rows = [...x.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) => [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => [...c[0].matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => paraOf(p[0]).text).join('\n')));
      out.push({ kind: 'table', rows });
    } else if (x === '<w:p/>') out.push({ kind: 'p', text: '', bold: false, align: 'left', size: 11 });
    else out.push(paraOf(x));
  }
  return out;
}

export function docxToPdf(buf: Buffer, title: string): Promise<Buffer> {
  const blocks = docxBlocks(buf);
  const doc = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 50, left: 56, right: 56 }, info: { Title: title } });
  doc.registerFont('r', FONT);
  doc.registerFont('b', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const L = doc.page.margins.left;
  const W = doc.page.width - L - doc.page.margins.right;
  for (const b of blocks) {
    if (b.kind === 'p') {
      doc.font(b.bold ? 'b' : 'r').fontSize(b.size * 0.92).fillColor('#000');
      if (!b.text.trim()) { doc.moveDown(0.5); continue; }
      doc.text(b.text.replace(/\t/g, '    '), L, doc.y, { width: W, align: b.align, paragraphGap: 3 });
    } else {
      const cols = Math.max(...b.rows.map((r) => r.length), 1);
      const cw = W / cols;
      for (const [ri, row] of b.rows.entries()) {
        doc.font(ri === 0 ? 'b' : 'r').fontSize(9);
        const h = Math.max(...row.map((c) => doc.heightOfString(c || ' ', { width: cw - 8 })), 12) + 6;
        if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
        const y = doc.y;
        row.forEach((c, i) => {
          doc.rect(L + i * cw, y, cw, h).strokeColor('#999').lineWidth(0.5).stroke();
          doc.fillColor('#000').text(c, L + i * cw + 4, y + 3, { width: cw - 8 });
        });
        doc.x = L; doc.y = y + h;
      }
      doc.moveDown(0.6);
    }
  }
  doc.end();
  return done;
}

// ---------- Mẫu ví dụ (chỉ minh hoạ biến, không phải văn bản pháp lý) ----------

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function wp(text: string, o: { bold?: boolean; center?: boolean; size?: number } = {}) {
  const rpr = `<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${o.bold ? '<w:b/>' : ''}<w:sz w:val="${(o.size ?? 12) * 2}"/></w:rPr>`;
  return `<w:p>${o.center ? '<w:pPr><w:jc w:val="center"/></w:pPr>' : ''}<w:r>${rpr}<w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
}
function wtable(rows: string[][]) {
  const cell = (t: string, bold: boolean) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${wp(t, { bold, size: 11 })}</w:tc>`;
  const border = '<w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders>';
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>${border}</w:tblPr>${rows.map((r, i) => `<w:tr>${r.map((c) => cell(c, i === 0)).join('')}</w:tr>`).join('')}</w:tbl>`;
}

/** Tạo tệp Word ví dụ có đủ nhóm biến để chủ sàn chép cách đặt biến vào mẫu thật của mình. */
export function sampleContractTemplate(): Buffer {
  const body = [
    wp('{{cua_hang.ten}}', { bold: true, center: true, size: 13 }),
    wp('MẪU VÍ DỤ CÁCH ĐẶT BIẾN (KHÔNG PHẢI VĂN BẢN PHÁP LÝ)', { bold: true, center: true, size: 14 }),
    wp('Thay phần chữ bằng mẫu hợp đồng của chủ đầu tư; giữ các biến trong ngoặc nhọn đôi để hệ thống tự điền.', { center: true, size: 10 }),
    wp(''),
    wp('Mã giao dịch: {{ma_giao_dich}}    Ngày lập: {{ngay_ky}}'),
    wp('BÊN MUA', { bold: true }),
    wp('Họ tên: {{nguoi_mua.ho_ten}}    Điện thoại: {{nguoi_mua.sdt}}'),
    wp('CCCD: {{nguoi_mua.cccd}}    Ngày cấp: {{nguoi_mua.ngay_cap_cccd}}'),
    wp('Địa chỉ thường trú: {{nguoi_mua.dia_chi}}'),
    wp('Người đồng sở hữu:'),
    wp('{{#dong_so_huu}}- {{ho_ten}} ({{quan_he}}), CCCD {{cccd}}, ĐT {{sdt}}{{/dong_so_huu}}'),
    wp('CĂN HỘ', { bold: true }),
    wp('Dự án {{du_an.ten}}, chủ đầu tư {{du_an.chu_dau_tu}}, vị trí {{du_an.vi_tri}}'),
    wp('Căn {{can.ma}}, block {{can.block}}, tầng {{can.tang}}, loại {{can.loai}}, diện tích thông thủy {{can.dien_tich_thong_thuy}} m², hướng {{can.huong}}'),
    wp('GIÁ VÀ THANH TOÁN', { bold: true }),
    wp('Giá niêm yết: {{gia.niem_yet}} ₫. Chiết khấu: {{gia.chiet_khau}} ₫.'),
    wp('Giá trị sau chiết khấu: {{gia.tong}} ₫ ({{gia.tong_bang_chu}}). Kinh phí bảo trì: {{gia.kpbt}} ₫.'),
    wp('Tiền đặt cọc: {{coc.so_tien}} ₫ ({{coc.bang_chu}}). Đã thanh toán: {{da_thanh_toan}} ₫. Còn lại: {{con_lai}} ₫.'),
    wp('Phương án thanh toán: {{phuong_an}}'),
    wtable([['Đợt', 'Nội dung', 'Tỷ lệ', 'Số tiền (₫)', 'Hạn'], ['{{#cac_dot}}{{dot}}', '{{noi_dung}}', '{{ty_le}}', '{{so_tien}}', '{{han}}{{/cac_dot}}']]),
    wp(''),
    wp('Lịch thanh toán dạng dòng:'),
    wp('{{lich_thanh_toan}}'),
    wp(''),
    wp('Nhân viên phụ trách: {{nhan_vien.ho_ten}} ({{nhan_vien.sdt}})'),
  ].join('');
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', docXml);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }) as Buffer;
}

// ---------- Quản lý mẫu ----------

export const ContractTemplateMeta = z.object({
  name: z.string({ error: 'Nhập tên mẫu' }).trim().min(1, 'Nhập tên mẫu').max(120),
  projectId: z.string().uuid().nullish().transform((v) => v ?? null),
  milestone: z.string().max(40).nullish().transform((v) => v || null),
  active: z.boolean().optional(),
});

export async function listContractTemplates(tx: Tx, f: { projectId?: string; activeOnly?: boolean } = {}) {
  let q = tx.selectFrom('re_contract_templates as t').innerJoin('attachments as a', 'a.id', 't.attachment_id').leftJoin('re_projects as p', 'p.id', 't.project_id')
    .select(['t.id', 't.name', 't.project_id', 'p.name as project_name', 't.milestone', 't.attachment_id', 'a.file_name', 'a.size_bytes', 't.variables', 't.active', 't.created_at', 't.updated_at'])
    .orderBy('t.name');
  if (f.activeOnly) q = q.where('t.active', '=', true);
  if (f.projectId) q = q.where((eb) => eb.or([eb('t.project_id', 'is', null), eb('t.project_id', '=', f.projectId!)]));
  return q.execute();
}

export async function createContractTemplate(tx: Tx, tenantId: string, meta: unknown, file: { fileName: string; data: Buffer }, actor: Actor, opts: { store: FileStore; maxBytes: number }) {
  const v = ContractTemplateMeta.parse(meta);
  if (!/\.docx$/i.test(file.fileName)) throw invalid('Chỉ nhận mẫu Word .docx (Word: Lưu thành > Word Document)');
  const info = inspectTemplate(file.data);
  if (info.unknown.length) throw invalid(`Mẫu có biến hệ thống không nhận ra: ${info.unknown.slice(0, 8).map((x) => `{{${x}}}`).join(', ')}. Xem danh sách biến và sửa lại.`);
  if (v.projectId && !(await tx.selectFrom('re_projects').select('id').where('id', '=', v.projectId).executeTakeFirst())) throw notFound('dự án');
  const id = newId();
  const att = await addAttachment(tx, tenantId, { entity: 'contract_template', entityId: id, fileName: file.fileName, data: file.data }, actor, opts);
  const row = await tx.insertInto('re_contract_templates').values({
    tenant_id: tenantId, id, name: v.name, project_id: v.projectId, milestone: v.milestone, attachment_id: att.id, variables: json(info.variables), active: v.active ?? true,
    created_by: actor.type === 'user' ? actor.id : null,
  }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 're.contract_template_create', 're_contract_templates', id, null, { name: v.name, variables: info.variables.length });
  return { ...row, unknown: info.unknown };
}

export async function updateContractTemplate(tx: Tx, tenantId: string, id: string, meta: unknown, actor: Actor) {
  const v = ContractTemplateMeta.parse(meta);
  const cur = await tx.selectFrom('re_contract_templates').selectAll().where('id', '=', id).executeTakeFirst();
  if (!cur) throw notFound('mẫu hợp đồng');
  const row = await tx.updateTable('re_contract_templates').set({ name: v.name, project_id: v.projectId, milestone: v.milestone, ...(v.active !== undefined ? { active: v.active } : {}), updated_at: new Date() })
    .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 're.contract_template_update', 're_contract_templates', id, { name: cur.name, active: cur.active }, { name: row.name, active: row.active });
  return row;
}

/** Điền mẫu cho giao dịch: trả tệp Word hoặc PDF, lưu bản đã điền vào tệp của giao dịch để đối chiếu. */
export async function generateContract(tx: Tx, tenantId: string, txnId: string, templateId: string, format: 'docx' | 'pdf', actor: Actor,
  opts: { access?: DataAccess; readStore: (kind: string) => FileStore; writeStore: FileStore; maxBytes: number }) {
  const tpl = await tx.selectFrom('re_contract_templates').selectAll().where('id', '=', templateId).executeTakeFirst();
  if (!tpl) throw notFound('mẫu hợp đồng');
  if (!tpl.active) throw invalid('Mẫu này đã ngừng dùng');
  const t = await tx.selectFrom('re_transactions').select(['id', 'code', 'project_id', 'status']).where('id', '=', txnId).executeTakeFirst();
  if (!t) throw notFound('giao dịch');
  if (t.status === 'cancelled') throw invalid('Giao dịch đã huỷ');
  if (tpl.project_id && tpl.project_id !== t.project_id) throw new DomainError('conflict', 'Mẫu này dành cho dự án khác');
  const att = await tx.selectFrom('attachments').select(['storage']).where('id', '=', tpl.attachment_id).executeTakeFirstOrThrow();
  const { data: source } = await readAttachment(tx, tpl.attachment_id, opts.readStore(att.storage));
  const data = await contractData(tx, txnId, opts.access);
  const docx = renderContractDocx(source, data);
  const base = `${tpl.name} - ${t.code}`.replace(/[\\/:*?"<>|]/g, '-');
  const out = format === 'pdf' ? await docxToPdf(docx, base) : docx;
  const fileName = `${base}.${format}`;
  const saved = await addAttachment(tx, tenantId, { entity: 'transaction', entityId: txnId, fileName, data: out }, actor, { store: opts.writeStore, maxBytes: opts.maxBytes });
  await tx.insertInto('re_txn_events').values({
    tenant_id: tenantId, id: newId(), txn_id: txnId, kind: 'contract_generated', to_value: tpl.name, note: fileName, data: json({ templateId, attachmentId: saved.id, format }),
    actor_type: actor.type, actor_id: actor.id ?? null,
  }).execute();
  return { fileName, data: out, contentType: format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', attachmentId: saved.id };
}
