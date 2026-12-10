import PDFDocument from 'pdfkit';
import { fmtDate, type SheetSnapshot } from './re-pricing';

/** Phông có đủ dấu tiếng Việt (Helvetica mặc định của PDF không có) */
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf');
const FONT_BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSansCondensed-Bold.ttf');

const vnd = (n: number) => `${new Intl.NumberFormat('vi-VN').format(Math.round(n))} ₫`;
const num = (n: number) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(n);

export interface PriceSheetPdfInput {
  code: string; createdAt: Date; validUntil: string | null; status: string; snapshot: SheetSnapshot;
  store: { name: string; address?: string; phone?: string; taxCode?: string };
  terms?: string | null;
}

/**
 * Phiếu tính giá dạng PDF (A4) để gửi Zalo và lưu hồ sơ khách. Toàn bộ số liệu lấy từ bản chụp phiếu đã tính từ DB.
 */
export function renderPriceSheetPdf(p: PriceSheetPdfInput): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 42, right: 42 }, info: { Title: `Phiếu tính giá ${p.code}`, Author: p.store.name } });
  doc.registerFont('r', FONT);
  doc.registerFont('b', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });

  const L = doc.page.margins.left;
  const W = doc.page.width - L - doc.page.margins.right;
  const { project, unit, plan, calc, depositDate, contactName, createdByName } = p.snapshot;
  const accent = '#1f4e79';
  const muted = '#666666';

  // Đầu trang: cửa hàng
  doc.font('b').fontSize(13).fillColor(accent).text(p.store.name.toUpperCase(), L, 40, { width: W * 0.62 });
  doc.font('r').fontSize(8.5).fillColor(muted);
  const contact = [p.store.address, p.store.phone ? `ĐT: ${p.store.phone}` : '', p.store.taxCode ? `MST: ${p.store.taxCode}` : ''].filter(Boolean).join(' · ');
  if (contact) doc.text(contact, { width: W * 0.62 });
  doc.font('r').fontSize(8.5).fillColor(muted).text(`Số phiếu: ${p.code}`, L + W * 0.62, 42, { width: W * 0.38, align: 'right' })
    .text(`Ngày lập: ${fmtDate(new Date(p.createdAt.getTime() + 7 * 3_600_000).toISOString().slice(0, 10))}`, { width: W * 0.38, align: 'right' })
    .text(`Hiệu lực đến: ${p.validUntil ? fmtDate(p.validUntil) : '—'}`, { width: W * 0.38, align: 'right' });

  doc.moveDown(1.2);
  doc.y = Math.max(doc.y, 92);
  doc.font('b').fontSize(17).fillColor('#000').text('PHIẾU TÍNH GIÁ', L, doc.y, { width: W, align: 'center' });
  doc.font('r').fontSize(10).fillColor(muted).text(`Dự án ${project.name}${project.developer ? ` · Chủ đầu tư ${project.developer}` : ''}`, { width: W, align: 'center' });
  doc.moveDown(0.8);

  // Bảng hai cột nhãn: giá trị
  const kv = (rows: [string, string][], title: string) => {
    doc.font('b').fontSize(10.5).fillColor(accent).text(title, L, doc.y);
    doc.moveTo(L, doc.y + 1).lineTo(L + W, doc.y + 1).strokeColor('#c9d6e3').lineWidth(0.8).stroke();
    doc.moveDown(0.35);
    const half = Math.ceil(rows.length / 2);
    const colW = W / 2;
    const top = doc.y;
    let maxY = top;
    [rows.slice(0, half), rows.slice(half)].forEach((col, ci) => {
      let y = top;
      for (const [k, v] of col) {
        doc.font('r').fontSize(9).fillColor(muted).text(k, L + ci * colW, y, { width: colW * 0.42 });
        doc.font('b').fontSize(9).fillColor('#000').text(v, L + ci * colW + colW * 0.42, y, { width: colW * 0.56 });
        y = Math.max(doc.y, y + 13) + 2;
      }
      maxY = Math.max(maxY, y);
    });
    doc.y = maxY + 6;
    doc.x = L;
  };

  kv([
    ['Khách hàng', contactName ?? '—'],
    ['Nhân viên tư vấn', createdByName ?? '—'],
    ['Ngày cọc dự kiến', fmtDate(depositDate)],
    ['Phương án', plan?.name ?? 'Chưa chọn'],
  ], 'Thông tin chung');

  const unitRows: [string, string][] = [['Mã căn', unit.sku]];
  if (unit.block) unitRows.push(['Block', unit.block]);
  if (unit.floor) unitRows.push(['Tầng', unit.floor]);
  if (unit.type) unitRows.push(['Loại căn', unit.type]);
  if (unit.bedrooms !== null) unitRows.push(['Phòng ngủ / WC', `${unit.bedrooms}${unit.wc !== null ? ` / ${unit.wc}` : ''}`]);
  if (unit.areaNet !== null) unitRows.push(['DT thông thủy', `${num(unit.areaNet)} m²`]);
  if (unit.areaGross !== null) unitRows.push(['DT tim tường', `${num(unit.areaGross)} m²`]);
  if (unit.landArea !== null) unitRows.push(['DT đất', `${num(unit.landArea)} m²`]);
  if (unit.direction) unitRows.push(['Hướng', unit.direction]);
  if (unit.view) unitRows.push(['View', unit.view]);
  kv(unitRows, 'Thông tin căn');

  // Giá
  doc.font('b').fontSize(10.5).fillColor(accent).text('Giá và chiết khấu', L, doc.y);
  doc.moveTo(L, doc.y + 1).lineTo(L + W, doc.y + 1).strokeColor('#c9d6e3').stroke();
  doc.moveDown(0.35);
  const line = (k: string, v: string, o: { bold?: boolean; color?: string; size?: number } = {}) => {
    const y = doc.y;
    doc.font(o.bold ? 'b' : 'r').fontSize(o.size ?? 9.5).fillColor(o.color ?? '#000').text(k, L, y, { width: W * 0.66 });
    const h = doc.y;
    doc.font(o.bold ? 'b' : 'r').fontSize(o.size ?? 9.5).fillColor(o.color ?? '#000').text(v, L + W * 0.66, y, { width: W * 0.34, align: 'right' });
    doc.y = Math.max(h, doc.y) + 2;
  };
  line('Giá bán niêm yết (gồm VAT và kinh phí bảo trì)', vnd(calc.priceVnd));
  if (unit.priceBeforeVat !== null) line('   Trong đó giá trước VAT', vnd(unit.priceBeforeVat), { color: muted, size: 8.5 });
  if (unit.vat !== null) line('   Thuế VAT', vnd(unit.vat), { color: muted, size: 8.5 });
  if (calc.maintenanceVnd) line('   Kinh phí bảo trì (không chiết khấu)', vnd(calc.maintenanceVnd), { color: muted, size: 8.5 });
  for (const d of calc.discounts) line(`Chiết khấu: ${d.name}${d.kind === 'percent' ? ` (${num(d.value)}%)` : ''}`, `-${vnd(d.amountVnd)}`, { color: '#a8071a' });
  if (calc.extraDiscountVnd) line(p.status === 'approved' ? 'Chiết khấu thêm (đã duyệt)' : 'Chiết khấu thêm', `-${vnd(calc.extraDiscountVnd)}`, { color: '#a8071a' });
  if (calc.discountVnd) line(`Tổng chiết khấu (${num(calc.discountPct)}%)`, `-${vnd(calc.discountVnd)}`, { color: '#a8071a' });
  line('GIÁ SAU CHIẾT KHẤU (chưa gồm KPBT)', vnd(calc.netVnd), { bold: true, size: 11 });
  if (calc.maintenanceVnd) line('Tổng khách thanh toán (gồm KPBT)', vnd(calc.totalPayableVnd), { bold: true });
  if (unit.areaNet) line('Đơn giá sau chiết khấu / m² thông thủy', vnd(calc.netVnd / unit.areaNet), { color: muted, size: 8.5 });
  doc.moveDown(0.6);

  // Lịch thanh toán
  if (calc.schedule.length) {
    doc.font('b').fontSize(10.5).fillColor(accent).text(`Lịch thanh toán: ${plan?.name ?? ''}`, L, doc.y);
    doc.moveDown(0.3);
    const hasBank = calc.schedule.some((r) => r.bankVnd > 0);
    const cols = hasBank
      ? [{ t: 'Đợt', w: 0.07 }, { t: 'Nội dung', w: 0.31 }, { t: 'Tỷ lệ', w: 0.08 }, { t: 'Hạn', w: 0.16 }, { t: 'Khách trả', w: 0.19 }, { t: 'Ngân hàng', w: 0.19 }]
      : [{ t: 'Đợt', w: 0.07 }, { t: 'Nội dung', w: 0.38 }, { t: 'Tỷ lệ', w: 0.09 }, { t: 'Hạn', w: 0.2 }, { t: 'Số tiền', w: 0.26 }];
    const row = (cells: string[], o: { bold?: boolean; fill?: string } = {}) => {
      const y = doc.y;
      const heights = cells.map((c, i) => doc.font(o.bold ? 'b' : 'r').fontSize(8.5).heightOfString(c, { width: cols[i]!.w * W - 6 }));
      const h = Math.max(...heights) + 6;
      if (y + h > doc.page.height - doc.page.margins.bottom - 20) { doc.addPage(); return row(cells, o); }
      if (o.fill) doc.rect(L, y, W, h).fill(o.fill);
      let x = L;
      cells.forEach((c, i) => {
        const right = i >= cols.length - (hasBank ? 2 : 1) || i === 2;
        doc.font(o.bold ? 'b' : 'r').fontSize(8.5).fillColor('#000').text(c, x + 3, y + 3, { width: cols[i]!.w * W - 6, align: right ? 'right' : 'left' });
        x += cols[i]!.w * W;
      });
      doc.moveTo(L, y + h).lineTo(L + W, y + h).strokeColor('#e3e8ee').lineWidth(0.5).stroke();
      doc.y = y + h;
    };
    row(cols.map((c) => c.t), { bold: true, fill: '#eef3f8' });
    for (const r of calc.schedule) {
      const due = r.dueDate ? `${fmtDate(r.dueDate)}${r.dueText && r.kind === 'installment' && !r.dueText.startsWith('Ngay') && r.dueText !== fmtDate(r.dueDate) ? `\n(${r.dueText})` : ''}` : r.dueText;
      const label = `${r.label}${r.note ? `\n${r.note}` : ''}`;
      const pct = r.percent !== null ? `${num(r.percent)}%` : '';
      row(hasBank ? [String(r.no), label, pct, due, vnd(r.customerVnd), r.bankVnd ? vnd(r.bankVnd) : ''] : [String(r.no), label, pct, due, vnd(r.amountVnd)]);
    }
    const tc = calc.schedule.reduce((a, r) => a + r.customerVnd, 0);
    const tb = calc.schedule.reduce((a, r) => a + r.bankVnd, 0);
    row(hasBank ? ['', 'Tổng', '', '', vnd(tc), vnd(tb)] : ['', 'Tổng', '', '', vnd(tc)], { bold: true });
    doc.moveDown(0.6);
  }

  if (calc.loan) {
    const l = calc.loan;
    kv([
      ['Ngân hàng', l.bank ?? 'Theo ngân hàng liên kết'],
      ['Số tiền vay', `${vnd(l.loanVnd)} (${num(l.loanPct)}%)`],
      ['Thời hạn / lãi suất', `${l.months} tháng / ${num(l.ratePct)}%/năm`],
      ['Ân hạn, hỗ trợ lãi', l.graceMonths ? `${l.graceMonths} tháng` : 'Không'],
      ['Trả tháng đầu (ước tính)', vnd(l.firstPaymentVnd)],
      ['Trả tháng cuối (ước tính)', vnd(l.lastPaymentVnd)],
      ['Tổng lãi (ước tính)', vnd(l.totalInterestVnd)],
    ], 'Khoản vay ngân hàng (ước tính, dư nợ giảm dần)');
  }

  doc.moveDown(0.4);
  doc.font('r').fontSize(8).fillColor(muted).text([
    'Giá theo bảng giá và chính sách bán hàng hiện hành của chủ đầu tư; phiếu chỉ có giá trị đến ngày hiệu lực ghi trên phiếu.',
    'Hạn các đợt theo mốc xây dựng sẽ được thông báo khi dự án đạt mốc. Số liệu khoản vay là ước tính, theo phê duyệt của ngân hàng.',
    p.terms ?? '',
  ].filter(Boolean).join('\n'), L, doc.y, { width: W });

  doc.end();
  return done;
}
