import { ToolRegistry } from '@crm/agent-core';
import type { Actor } from '@crm/contracts';
import { withTenant, type Db } from '@crm/db';
import { createOrder, createContact, handoffToHuman, searchProducts } from '@crm/domain';
import type { IntegrationRegistry } from '@crm/integrations';
import { requestPayment } from './payment-request';

const ORDER_STATUS_VI: Record<string, string> = { draft: 'chờ xác nhận', confirmed: 'đã xác nhận, chờ giao', shipping: 'đang giao', completed: 'đã giao xong', cancelled: 'đã hủy' };
const PAYMENT_STATUS_VI: Record<string, string> = { unpaid: 'chưa thanh toán', partial: 'đã trả một phần', paid: 'đã thanh toán', overpaid: 'trả thừa', refunded: 'đã hoàn tiền' };

export interface SalesToolScope { conversationId: string; contactId: string }

/**
 * Công cụ của Agent Tư vấn bán hàng. Mỗi tool chạy trong transaction riêng gắn tenant (RLS),
 * nên agent không thể đọc/ghi dữ liệu của tenant khác dù LLM có "bịa" ID.
 */
export function buildSalesTools(db: Db, integrations: IntegrationRegistry, scope: SalesToolScope, agentKey = 'sales_chat'): ToolRegistry {
  const actor: Actor = { type: 'agent', id: agentKey };
  return new ToolRegistry()
    .register<{ query: string }, unknown>({
      name: 'search_products', risk: 'read', permission: 'order:read',
      description: 'Tìm sản phẩm theo tên/mã, trả về giá và tồn kho hiện tại.',
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'Tên hoặc mã sản phẩm' } }, required: ['query'] },
      execute: (a, ctx) => withTenant(db, ctx.tenantId, (tx) => searchProducts(tx, a.query)),
    })
    .register<{ fullName?: string; phone?: string; email?: string }, unknown>({
      name: 'update_contact', risk: 'write', permission: 'contact:write',
      description: 'Cập nhật tên/SĐT/email của khách đang chat khi khách cung cấp.',
      parameters: { type: 'object', properties: { fullName: { type: 'string' }, phone: { type: 'string' }, email: { type: 'string' } } },
      execute: (a, ctx) => withTenant(db, ctx.tenantId, async (tx) => {
        await tx.updateTable('contacts').set({ ...(a.fullName ? { full_name: a.fullName } : {}), ...(a.phone ? { phone: a.phone } : {}), ...(a.email ? { email: a.email } : {}), updated_at: new Date() })
          .where('id', '=', scope.contactId).execute();
        return { ok: true };
      }),
    })
    .register<Record<string, never>, unknown>({
      name: 'get_my_orders', risk: 'read', permission: 'order:read',
      description: 'Xem 5 đơn gần nhất của khách đang chat: mã đơn, trạng thái, tổng tiền, đã trả, còn nợ.',
      parameters: { type: 'object', properties: {} },
      execute: (_a, ctx) => withTenant(db, ctx.tenantId, async (tx) => {
        const rows = await tx.selectFrom('orders').select(['code', 'status', 'payment_status', 'total_vnd', 'paid_vnd', 'cod', 'created_at'])
          .where('contact_id', '=', scope.contactId).orderBy('created_at', 'desc').limit(5).execute();
        return rows.map((o) => ({
          orderCode: o.code, status: ORDER_STATUS_VI[o.status] ?? o.status, paymentStatus: PAYMENT_STATUS_VI[o.payment_status] ?? o.payment_status,
          totalVnd: Number(o.total_vnd), paidVnd: Number(o.paid_vnd), dueVnd: o.status === 'cancelled' ? 0 : Math.max(0, Number(o.total_vnd) - Number(o.paid_vnd)), cod: o.cod,
          createdAt: o.created_at,
        }));
      }),
    })
    .register<{ items: { productId: string; quantity: number }[]; recipientName?: string; recipientPhone?: string; shipAddress?: string; note?: string; cod?: boolean }, unknown>({
      name: 'create_order', risk: 'write', permission: 'order:write',
      description: 'Tạo đơn nháp cho khách đang chat, kèm người nhận, SĐT, địa chỉ giao. Giá lấy từ danh mục, không truyền giá, không tự giảm giá.',
      parameters: {
        type: 'object',
        properties: {
          items: { type: 'array', items: { type: 'object', properties: { productId: { type: 'string' }, quantity: { type: 'number', exclusiveMinimum: 0, description: 'Số lượng; được lẻ nếu đơn vị tính cho phép (3.2 md)' } }, required: ['productId', 'quantity'] } },
          recipientName: { type: 'string' }, recipientPhone: { type: 'string' }, shipAddress: { type: 'string' },
          note: { type: 'string', description: 'Ghi chú của khách (giờ giao, gói quà...)' },
          cod: { type: 'boolean', description: 'Khách muốn trả tiền khi nhận hàng' },
        },
        required: ['items'],
      },
      execute: (a, ctx) => withTenant(db, ctx.tenantId, async (tx) => {
        // Chỉ nhận sản phẩm và số lượng: bỏ mọi chiết khấu LLM có thể chèn vào
        const items = a.items.map((i) => ({ productId: i.productId, quantity: i.quantity }));
        const o = await createOrder(tx, ctx.tenantId, {
          contactId: scope.contactId, items, recipientName: a.recipientName, recipientPhone: a.recipientPhone, shipAddress: a.shipAddress, note: a.note, cod: a.cod,
        }, actor, { source: 'chat' });
        return { orderCode: o.code, totalVnd: o.totalVnd };
      }),
    })
    .register<{ orderCode: string }, unknown>({
      name: 'create_payment_link', risk: 'send', permission: 'order:write',
      description: 'Tạo QR/link thanh toán cho số còn nợ của đơn (Tingee/VietQR theo cấu hình shop) để gửi khách.',
      parameters: { type: 'object', properties: { orderCode: { type: 'string' } }, required: ['orderCode'] },
      execute: (a, ctx) => withTenant(db, ctx.tenantId, async (tx) => {
        const order = await tx.selectFrom('orders').select('id').where('code', '=', a.orderCode.trim().toUpperCase()).where('contact_id', '=', scope.contactId).executeTakeFirst();
        if (!order) return { error: 'Không tìm thấy đơn của khách này' };
        try {
          const r = await requestPayment(tx, integrations, ctx.tenantId, order.id, actor);
          return { orderCode: r.orderCode, amountVnd: r.amountVnd, payUrl: r.payUrl, qrPayload: r.qrPayload, expiresAt: r.expiresAt, account: r.account };
        } catch (e) { return { error: (e as Error).message }; }
      }),
    })
    .register<{ reason: string }, unknown>({
      name: 'handoff_to_human', risk: 'write', permission: 'conversation:reply',
      description: 'Chuyển cho nhân viên khi khách phàn nàn, hỏi ngoài phạm vi, hoặc yêu cầu gặp người.',
      parameters: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
      execute: (a, ctx) => withTenant(db, ctx.tenantId, async (tx) => { await handoffToHuman(tx, ctx.tenantId, scope.conversationId, a.reason, actor); return { handedOff: true }; }),
    })
    .register<{ fullName: string; phone?: string }, unknown>({
      name: 'create_contact', risk: 'write', permission: 'contact:write',
      description: 'Tạo hồ sơ khách mới (dùng cho trợ lý nội bộ).',
      parameters: { type: 'object', properties: { fullName: { type: 'string' }, phone: { type: 'string' } }, required: ['fullName'] },
      execute: (a, ctx) => withTenant(db, ctx.tenantId, (tx) => createContact(tx, ctx.tenantId, { fullName: a.fullName, phone: a.phone }, actor)),
    });
}
