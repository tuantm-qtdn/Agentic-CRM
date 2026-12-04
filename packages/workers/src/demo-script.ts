import { LEAD_SCORING_MARKER } from '@crm/agent-core';
import type { ChatRequest, Message } from '@crm/llm';

/**
 * Kịch bản LLM giả lập cho demo không cần khóa API: hiểu vài ý định cơ bản bằng từ khóa
 * và gọi tool thật (search_products, handoff_to_human) để thấy luồng agent chạy đầu-cuối.
 */
export function salesDemoScript(req: ChatRequest): Message {
  if (req.messages[0]?.role === 'system' && req.messages[0].content.startsWith(LEAD_SCORING_MARKER)) return leadScoringDemo(req);
  const last = req.messages[req.messages.length - 1];
  if (last?.role === 'tool') {
    const out = safeParse(last.content);
    if (last.name === 'search_products' && Array.isArray(out)) {
      if (out.length === 0) return reply('Dạ em chưa tìm thấy sản phẩm này ạ. Anh/chị mô tả thêm giúp em nhé?');
      const lines = out.map((p: { name: string; priceVnd: number; stock: number | null }) => `• ${p.name}: ${p.priceVnd.toLocaleString('vi-VN')}đ${p.stock === null || p.stock > 0 ? '' : ' (tạm hết hàng)'}`);
      return reply(`Dạ em là trợ lý AI của shop. Em gửi anh/chị thông tin ạ:\n${lines.join('\n')}\nAnh/chị muốn đặt sản phẩm nào ạ?`);
    }
    if (last.name === 'handoff_to_human') return reply('Dạ em đã chuyển nhân viên hỗ trợ, anh/chị đợi em một chút ạ.');
    return reply('Dạ em đã ghi nhận ạ.');
  }
  const text = (last?.content ?? '').toLowerCase();
  if (/khiếu nại|phàn nàn|gặp nhân viên|nguoi that|người thật|bực/.test(text)) return call('handoff_to_human', { reason: 'Khách yêu cầu gặp nhân viên' });
  const m = text.match(/(sữa rửa mặt|sua rua mat|kem chống nắng|kem chong nang|nước hoa hồng|nuoc hoa hong|toner|kem|sữa|serum)/);
  if (m || /giá|gia bao nhieu|bao nhiêu|còn hàng|con hang/.test(text)) return call('search_products', { query: m?.[1] ?? '' });
  return reply('Dạ em là trợ lý AI của shop, anh/chị cần tư vấn sản phẩm nào ạ?');
}

const reply = (content: string): Message => ({ role: 'assistant', content });
const call = (name: string, args: Record<string, unknown>): Message => ({ role: 'assistant', content: '', toolCalls: [{ id: `call_${name}_${Date.now()}`, name, arguments: args }] });
function safeParse(s: string): unknown { try { return JSON.parse(s); } catch { return s; } }

/** A2 giả lập: khách hỏi giá, số lượng, giao hàng thì cộng điểm; nói để sau, đắt thì trừ. */
function leadScoringDemo(req: ChatRequest): Message {
  const text = (req.messages.find((m) => m.role === 'user')?.content ?? '').toLowerCase();
  const buy = (text.match(/giá|bao nhiêu|số lượng|ship|giao|địa chỉ|chuyển khoản|lấy \d|mua|đặt/g) ?? []).length;
  const cold = (text.match(/để sau|tham khảo|đắt|chưa cần|thôi/g) ?? []).length;
  const delta = Math.max(-20, Math.min(20, buy * 5 - cold * 8));
  const reason = delta > 0 ? 'Khách hỏi cụ thể về giá, số lượng hoặc giao hàng' : delta < 0 ? 'Khách còn do dự hoặc chỉ tham khảo' : 'Chưa đủ thông tin để đánh giá thêm';
  return reply(JSON.stringify({ delta, reason }));
}
