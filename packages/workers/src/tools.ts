import { ToolRegistry } from '@crm/agent-core';
import type { Actor } from '@crm/contracts';
import { withTenant, type Db } from '@crm/db';
import { createOrder, createContact, handoffToHuman, searchProducts } from '@crm/domain';
import { resolveAdapter } from './adapters';
import type { IntegrationRegistry, PaymentProvider } from '@crm/integrations';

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
    .register<{ items: { productId: string; quantity: number }[] }, unknown>({
      name: 'create_order', risk: 'write', permission: 'order:write',
      description: 'Tạo đơn nháp cho khách đang chat. Giá lấy từ danh mục, không truyền giá.',
      parameters: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { productId: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } }, required: ['productId', 'quantity'] } } }, required: ['items'] },
      execute: (a, ctx) => withTenant(db, ctx.tenantId, async (tx) => {
        const o = await createOrder(tx, ctx.tenantId, { contactId: scope.contactId, items: a.items }, actor, { source: 'chat' });
        return { orderCode: o.code, totalVnd: o.totalVnd };
      }),
    })
    .register<{ orderCode: string }, unknown>({
      name: 'create_payment_link', risk: 'send', permission: 'order:write',
      description: 'Tạo link/QR thanh toán cho đơn (VietQR/VNPay theo cấu hình shop) để gửi khách.',
      parameters: { type: 'object', properties: { orderCode: { type: 'string' } }, required: ['orderCode'] },
      execute: (a, ctx) => withTenant(db, ctx.tenantId, async (tx) => {
        const order = await tx.selectFrom('orders').selectAll().where('code', '=', a.orderCode).where('contact_id', '=', scope.contactId).executeTakeFirst();
        if (!order) return { error: 'Không tìm thấy đơn của khách này' };
        const due = Number(order.total_vnd) - Number(order.paid_vnd);
        if (order.status === 'cancelled' || due <= 0) return { error: 'Đơn không còn khoản cần thu' };
        const { adapter, ctx: actx } = await resolveAdapter<PaymentProvider>(tx, integrations, ctx.tenantId, 'payment');
        const p = await adapter.createPayment(actx, { orderCode: order.code, amountVnd: due, description: `Thanh toan ${order.code}` });
        return { orderCode: order.code, amountVnd: due, ...p };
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
