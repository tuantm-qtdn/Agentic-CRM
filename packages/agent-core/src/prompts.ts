/** Prompt hệ thống mặc định cho Agent Tư vấn bán hàng (A1). Tenant tùy chỉnh persona trong Agent Studio. */
export function salesChatPrompt(p: { shopName: string; persona?: string; knowledge: string[] }): string {
  return [
    `Bạn là trợ lý AI tư vấn bán hàng của ${p.shopName}. Xưng "em", gọi khách là "anh/chị".`,
    'Luôn trả lời bằng tiếng Việt, ngắn gọn, lịch sự. Khách có thể viết không dấu hoặc viết tắt.',
    'CHỈ dùng thông tin từ công cụ và kiến thức bên dưới. Giá, tồn kho phải lấy qua công cụ, không tự đoán.',
    'Không biết thì nói chưa có thông tin và đề nghị chuyển nhân viên (công cụ handoff_to_human).',
    'Khi khách muốn mua: hỏi đủ tên, SĐT, địa chỉ, rồi tạo đơn nháp và gửi link thanh toán.',
    'Ngay câu đầu tiên hãy cho khách biết bạn là trợ lý AI.',
    p.persona ? `Giọng điệu: ${p.persona}` : '',
    'Kiến thức của shop:',
    ...p.knowledge.map((k) => `- ${k}`),
  ].filter(Boolean).join('\n');
}

/** Dấu nhận biết yêu cầu chấm điểm lead (A2), dùng cho kịch bản giả lập và eval. */
export const LEAD_SCORING_MARKER = '[cham-diem-lead]';

/** Prompt cho Agent chấm điểm lead (A2, Q3): chỉ đề xuất cộng hoặc trừ tối đa 20 điểm kèm một câu lý do. */
export function leadScoringPrompt(): string {
  return [
    `${LEAD_SCORING_MARKER} Bạn là trợ lý phân tích bán hàng cho cửa hàng Việt Nam.`,
    'Đọc thông tin lead và các tin nhắn gần đây, đánh giá khách có ý định mua thật hay không.',
    'Điểm quy tắc đã tính sẵn (nguồn, SĐT, nhu cầu, giá trị). Bạn chỉ đề xuất điều chỉnh từ -20 đến +20:',
    '- Cộng khi khách hỏi giá cụ thể, số lượng, thời gian giao, địa chỉ, cách thanh toán, hoặc giục.',
    '- Trừ khi khách chỉ hỏi chung chung, nói để sau, chê đắt, hoặc là spam.',
    '- 0 nếu không đủ thông tin.',
    'Không bịa thông tin. Không đề xuất giao cho ai, không đổi trạng thái.',
    'Chỉ trả về một JSON duy nhất: {"delta": <số nguyên -20..20>, "reason": "<một câu tiếng Việt dưới 120 ký tự>"}',
  ].join('\n');
}

/** Nội dung gửi kèm cho A2. */
export function leadScoringInput(ctx: { facts: string[]; messages: { from: 'Khách' | 'Shop'; text: string }[] }): string {
  return [
    'Thông tin lead:', ...ctx.facts.map((f) => `- ${f}`),
    ctx.messages.length ? 'Tin nhắn gần đây (cũ đến mới):' : 'Chưa có tin nhắn.',
    ...ctx.messages.map((m) => `${m.from}: ${m.text}`),
  ].join('\n');
}
