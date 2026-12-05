import type { AdapterContext, ConfigField, InvoicePayload, InvoiceProvider, InvoiceRef, InvoiceResult } from '../types';

const pad = (n: number, w: number) => String(n).padStart(w, '0');

/**
 * Hoá đơn giả lập (M12a): cấp số hoá đơn, mã tra cứu, mã cơ quan thuế giả để demo và kiểm thử.
 * Không gửi gì ra ngoài. Gọi lại cùng khoá trả lại hoá đơn đã cấp (giống Fkey của VNPT).
 * Mã số thuế người mua "0000000000" giả lập lỗi từ nhà cung cấp (để thử luồng Lỗi, Thử lại).
 */
export class MockInvoice implements InvoiceProvider {
  readonly kind = 'invoice' as const;
  readonly id = 'mock';
  readonly displayName = 'Hoá đơn giả lập';
  readonly configFields: ConfigField[] = [
    { key: 'templateCode', label: 'Mẫu số hoá đơn', placeholder: '1' },
    { key: 'series', label: 'Ký hiệu hoá đơn', placeholder: 'C26TAA' },
  ];
  private readonly issued = new Map<string, InvoiceResult>();
  private seq = 0;
  readonly cancelled: string[] = [];

  private make(p: InvoicePayload): InvoiceResult {
    const found = this.issued.get(p.key);
    if (found) return found;
    if (p.buyer.taxCode === '0000000000') throw new Error('Nhà cung cấp hoá đơn từ chối: mã số thuế người mua không hợp lệ');
    // Số hoá đơn giả lập không trùng giữa các lần khởi động: lấy theo thời gian + bộ đếm
    const no = pad((Math.floor(Date.now() / 1000) % 10_000_000) * 10 + (++this.seq % 10), 8);
    const r: InvoiceResult = {
      invoiceNo: no, templateCode: p.templateCode ?? '1', series: p.series ?? 'C26TAA', issuedAt: new Date().toISOString(),
      lookupCode: `GL${p.key.replace(/-/g, '').slice(0, 10).toUpperCase()}`, taxAuthorityCode: `M1-26-GL${no}`, pdfUrl: null,
    };
    this.issued.set(p.key, r);
    return r;
  }
  async issue(_ctx: AdapterContext, p: InvoicePayload) { return this.make(p); }
  async adjust(_ctx: AdapterContext, p: InvoicePayload) {
    if (!p.original) throw new Error('Thiếu hoá đơn gốc để điều chỉnh');
    return this.make(p);
  }
  async replace(_ctx: AdapterContext, p: InvoicePayload) {
    if (!p.original) throw new Error('Thiếu hoá đơn gốc để thay thế');
    return this.make(p);
  }
  async cancel(_ctx: AdapterContext, p: { original: InvoiceRef; reason: string }) { this.cancelled.push(p.original.key); }
  async find(_ctx: AdapterContext, key: string) { return this.issued.get(key) ?? null; }
}

const xmlEsc = (s: unknown) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
const ddmmyyyy = (iso: string) => { const d = new Date(new Date(iso).getTime() + 7 * 3_600_000); return `${pad(d.getUTCDate(), 2)}/${pad(d.getUTCMonth() + 1, 2)}/${d.getUTCFullYear()}`; };

/**
 * VNPT Invoice (khung, CHƯA CHẠY THẬT): theo dịch vụ web PublishService/BusinessService/PortalService mà VNPT cấp cho từng doanh nghiệp
 * (địa chỉ dạng https://<mst>-tt78.vnpt-invoice.com.vn). Khi có tài liệu API và tài khoản môi trường thử thì đối chiếu lại
 * tên trường XML, mã lỗi và bổ sung lấy PDF. Tài khoản, mật khẩu do chủ cửa hàng nhập ở trang Kết nối (lưu mã hoá).
 */
export class VnptInvoice implements InvoiceProvider {
  readonly kind = 'invoice' as const;
  readonly id = 'vnpt-invoice';
  readonly displayName = 'VNPT Invoice';
  readonly configFields: ConfigField[] = [
    { key: 'baseUrl', label: 'Địa chỉ dịch vụ VNPT Invoice', required: true, placeholder: 'https://0101234567-tt78.vnpt-invoice.com.vn' },
    { key: 'templateCode', label: 'Mẫu số hoá đơn', required: true, placeholder: '1/001' },
    { key: 'series', label: 'Ký hiệu hoá đơn', required: true, placeholder: 'C26TAA' },
    { key: 'account', label: 'Tài khoản quản trị (Account)', secret: true, required: true },
    { key: 'accountPass', label: 'Mật khẩu quản trị (ACpass)', secret: true, required: true },
    { key: 'username', label: 'Tài khoản dịch vụ (username)', secret: true, required: true },
    { key: 'password', label: 'Mật khẩu dịch vụ', secret: true, required: true },
  ];

  private async soap(ctx: AdapterContext, service: string, action: string, body: Record<string, string>): Promise<string> {
    const base = String(ctx.settings.baseUrl ?? '').replace(/\/$/, '');
    if (!base) throw new Error('Chưa nhập địa chỉ dịch vụ VNPT Invoice');
    const s = ctx.secrets;
    for (const k of ['account', 'accountPass', 'username', 'password']) if (!s[k]) throw new Error('Chưa nhập đủ tài khoản VNPT Invoice');
    const auth = { Account: s.account!, ACpass: s.accountPass!, username: s.username!, password: s.password!, pass: s.password! };
    const fields = Object.entries({ ...auth, ...body }).map(([k, v]) => `<${k}>${xmlEsc(v)}</${k}>`).join('');
    const env = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${action} xmlns="http://tempuri.org/">${fields}</${action}></soap:Body></soap:Envelope>`;
    const f = ctx.fetch ?? fetch;
    const res = await f(`${base}/${service}.asmx`, { method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', SOAPAction: `"http://tempuri.org/${action}"` }, body: env, signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`VNPT Invoice trả lỗi HTTP ${res.status}`);
    const m = text.match(new RegExp(`<${action}Result>([\\s\\S]*?)</${action}Result>`));
    const out = (m?.[1] ?? '').trim();
    if (!out || /^ERR/i.test(out)) throw new Error(`VNPT Invoice báo lỗi: ${out || 'không có phản hồi'}`);
    return out;
  }

  private invXml(p: InvoicePayload) {
    const b = p.buyer;
    const products = p.lines.map((l) => `<Product><ProdName>${xmlEsc(l.name)}</ProdName><ProdUnit>${xmlEsc(l.unit ?? '')}</ProdUnit><ProdQuantity>${l.quantity}</ProdQuantity>`
      + `<ProdPrice>${l.unitPriceVnd}</ProdPrice><Discount>${l.discountVnd}</Discount><VATRate>${l.vatRate}</VATRate><VATAmount>${l.vatVnd}</VATAmount><Amount>${l.amountVnd}</Amount></Product>`).join('');
    return `<Invoices><Inv><key>${xmlEsc(p.key)}</key><Invoice><CusName>${xmlEsc(b.type === 'company' ? b.name : '')}</CusName><Buyer>${xmlEsc(b.type === 'person' ? b.name : b.companyName ?? b.name)}</Buyer>`
      + `<CusTaxCode>${xmlEsc(b.taxCode ?? '')}</CusTaxCode><CusAddress>${xmlEsc(b.address ?? '')}</CusAddress><EmailDeliver>${xmlEsc(b.email ?? '')}</EmailDeliver><CusIdNumber>${xmlEsc(b.idNumber ?? '')}</CusIdNumber>`
      + `<PaymentMethod>${xmlEsc(p.paymentMethod ?? 'TM/CK')}</PaymentMethod><ArisingDate>${ddmmyyyy(p.issueDate)}</ArisingDate><Products>${products}</Products>`
      + `<Total>${p.subtotalVnd - p.discountVnd}</Total><VATAmount>${p.vatVnd}</VATAmount><Amount>${p.totalVnd}</Amount>`
      + (p.original ? `<OriginalInvoiceNo>${xmlEsc(p.original.invoiceNo)}</OriginalInvoiceNo><AdjustReason>${xmlEsc(p.reason ?? '')}</AdjustReason>` : '')
      + `</Invoice></Inv></Invoices>`;
  }

  /** "OK:<mẫu số>;<ký hiệu>-<fkey>_<số hoá đơn>" */
  private parseOk(out: string, p: InvoicePayload): InvoiceResult {
    const no = out.match(/_(\d+)\s*$/)?.[1] ?? out.match(/(\d{1,8})\s*$/)?.[1];
    if (!no) throw new Error(`Không đọc được số hoá đơn từ VNPT Invoice: ${out.slice(0, 120)}`);
    return { invoiceNo: no, templateCode: p.templateCode, series: p.series, lookupCode: p.key, issuedAt: new Date().toISOString(), pdfUrl: null };
  }

  private withConfig(ctx: AdapterContext, p: InvoicePayload): InvoicePayload {
    return { ...p, templateCode: p.templateCode ?? (ctx.settings.templateCode as string), series: p.series ?? (ctx.settings.series as string) };
  }
  async issue(ctx: AdapterContext, raw: InvoicePayload) {
    const p = this.withConfig(ctx, raw);
    const existing = await this.find(ctx, p.key).catch(() => null);
    if (existing) return existing;
    return this.parseOk(await this.soap(ctx, 'PublishService', 'ImportAndPublishInv', { xmlInvData: this.invXml(p), pattern: p.templateCode ?? '', serial: p.series ?? '', convert: '0' }), p);
  }
  async adjust(ctx: AdapterContext, raw: InvoicePayload) {
    const p = this.withConfig(ctx, raw);
    if (!p.original) throw new Error('Thiếu hoá đơn gốc để điều chỉnh');
    return this.parseOk(await this.soap(ctx, 'BusinessService', 'AdjustInvoiceAction', { xmlInvData: this.invXml(p), pattern: p.templateCode ?? '', serial: p.series ?? '', fkey: p.original.key, AttachFile: '', convert: '0' }), p);
  }
  async replace(ctx: AdapterContext, raw: InvoicePayload) {
    const p = this.withConfig(ctx, raw);
    if (!p.original) throw new Error('Thiếu hoá đơn gốc để thay thế');
    return this.parseOk(await this.soap(ctx, 'BusinessService', 'ReplaceInvoiceAction', { xmlInvData: this.invXml(p), pattern: p.templateCode ?? '', serial: p.series ?? '', fkey: p.original.key, AttachFile: '', convert: '0' }), p);
  }
  async cancel(ctx: AdapterContext, p: { original: InvoiceRef; reason: string }) {
    await this.soap(ctx, 'BusinessService', 'cancelInv', { fkey: p.original.key });
  }
  async find(ctx: AdapterContext, key: string): Promise<InvoiceResult | null> {
    const out = await this.soap(ctx, 'PortalService', 'listInvByCusFkey', { key, fromDate: '', toDate: '' }).catch((e: Error) => {
      if (/ERR:\s*6|không tồn tại|not\s*found/i.test(e.message)) return '';
      throw e;
    });
    const no = out.match(/<InvNum>(\d+)<\/InvNum>/)?.[1];
    if (!no) return null;
    return { invoiceNo: no, templateCode: out.match(/<Pattern>([^<]*)</)?.[1] ?? null, series: out.match(/<Serial>([^<]*)</)?.[1] ?? null, lookupCode: key, issuedAt: new Date().toISOString(), pdfUrl: null };
  }
}
