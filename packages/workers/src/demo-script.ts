import { INBOX_SUGGEST_MARKER, INBOX_SUMMARY_MARKER, LEAD_SCORING_MARKER, QUOTE_DRAFT_MARKER, TASK_DRAFT_MARKER, TICKET_TRIAGE_MARKER, DATA_QA_MARKER } from '@crm/agent-core';
import { classifyTicket, parseQuestion } from '@crm/domain';
import type { ChatRequest, Message } from '@crm/llm';

/**
 * Kịch bản LLM giả lập cho demo không cần khóa API: hiểu vài ý định cơ bản bằng từ khóa
 * và gọi tool thật (search_products, handoff_to_human) để thấy luồng agent chạy đầu-cuối.
 */
export function salesDemoScript(req: ChatRequest): Message {
  if (req.messages[0]?.role === 'system' && req.messages[0].content.startsWith(LEAD_SCORING_MARKER)) return leadScoringDemo(req);
  if (req.messages[0]?.role === 'system' && req.messages[0].content.startsWith(QUOTE_DRAFT_MARKER)) return quoteDraftDemo(req);
  if (req.messages[0]?.role === 'system' && req.messages[0].content.startsWith(TASK_DRAFT_MARKER)) return taskDraftDemo(req);
  if (req.messages[0]?.role === 'system' && req.messages[0].content.startsWith(DATA_QA_MARKER)) return reply(JSON.stringify(parseQuestion(req.messages.find((m) => m.role === 'user')?.content ?? '') ?? { metric: null }));
  if (req.messages[0]?.role === 'system' && req.messages[0].content.startsWith(TICKET_TRIAGE_MARKER)) return ticketTriageDemo(req);
  if (req.messages[0]?.role === 'system' && req.messages[0].content.startsWith(INBOX_SUMMARY_MARKER)) return inboxSummaryDemo(req);
  if (req.messages[0]?.role === 'system' && req.messages[0].content.startsWith(INBOX_SUGGEST_MARKER)) return inboxSuggestDemo(req);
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

/**
 * A4 giả lập: tách câu lệnh kiểu "báo giá cho chị Lan 0912345678: 2 kem chống nắng, 1 sữa rửa mặt, giảm 10%, hiệu lực 7 ngày".
 * Đủ cho demo và test đầu-cuối; LLM thật hiểu được câu tự do hơn.
 */
export function quoteDraftDemo(req: ChatRequest): Message {
  const text = req.messages.find((m) => m.role === 'user')?.content ?? '';
  // Gateway che SĐT thành <PHONE_n> trước khi gửi LLM và khôi phục ở câu trả lời: giữ nguyên token
  const phone = text.match(/<PHONE_\d+>|(?:\+?84|0)\d{9,10}/)?.[0] ?? null;
  const pct = text.match(/(?:giảm|giam|ck|chiết khấu|chiet khau)\s*(\d{1,2}(?:[.,]\d+)?)\s*%/i)?.[1];
  const vnd = text.match(/(?:giảm|giam|bớt|bot)\s*(\d+)\s*(k|nghìn|nghin|tr|triệu|trieu)\b/i);
  const days = text.match(/(?:hiệu lực|hieu luc|trong)\s*(\d{1,3})\s*(?:ngày|ngay)/i)?.[1];
  const customer = text.match(/(?:cho|khách|khach)\s+((?:anh|chị|chi|cô|co|chú|chu|em)?\s*[^\d,:;<]+?)(?=\s*(?:\d|<|,|:|;|$|sđt|sdt))/i)?.[1]?.trim() ?? null;
  const colon = text.indexOf(':');
  // Dấu phẩy giữa hai chữ số là dấu thập phân kiểu Việt ("3,25 md"); dấu phẩy có khoảng trắng mới là ngăn dòng
  const body = (colon >= 0 ? text.slice(colon + 1) : text).replace(/(\d),(\d)/g, '$1.$2');
  // Không có dấu hai chấm: bỏ lời mở đầu "báo giá (cho <khách> <SĐT>)" ở dòng đầu, phần còn lại vẫn là sản phẩm
  const intro = (seg: string, i: number) => (colon >= 0 || i > 0 ? seg : seg.replace(/^\s*(?:báo giá|bao gia)(?=\s|$)\s*/i, '')
    .replace(customer ? new RegExp(`^(?:cho|khách|khach)\\s+${customer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'i') : /^$/, '')
    .replace(/^\s*(?:<PHONE_\d+>|(?:\+?84|0)\d{9,10})\s*/, ''));
  const items = body.split(/[;,\n]|\s+(?:và|va)\s+/i).map((seg, i) => parseQuoteLine(intro(seg, i).trim()))
    .filter((i): i is { name: string; quantity: number } => !!i)
    .map((i) => ({ ...i, discountPct: pct ? Number(pct.replace(',', '.')) : null }));
  const discountVnd = vnd ? Number(vnd[1]) * (/^(tr|triệu|trieu)$/i.test(vnd[2]!) ? 1_000_000 : 1_000) : null;
  return reply(JSON.stringify({ customer, phone, items, discountVnd, validDays: days ? Number(days) : null, note: null }));
}

/** Đơn vị tính hay gặp trong câu lệnh báo giá (bỏ khỏi tên sản phẩm khi tìm trong danh mục) */
const UNIT = String.raw`(?:mét dài|met dai|mét vuông|met vuong|md|m2|m²|mét|met|m|cái|cai|chiếc|chiec|bộ|bo|hộp|hop|lọ|chai|tuýp|tuyp|gói|goi|lần|lan|cặp|cap|đôi|doi|tấm|tam|cuộn|cuon)`;
const LEAD = new RegExp(String.raw`^(\d+(?:\.\d+)?)\s*(?:x\s*)?(?:${UNIT}\s+)?(.+)$`, 'i');
const TRAIL = new RegExp(String.raw`^(.+?)\s+(?:x\s*)?(\d+(?:\.\d+)?)\s*(?:${UNIT})?$`, 'i');
const NOT_ITEM = /(giảm|giam|bớt|bot|chiết khấu|chiet khau|\bck\b|hiệu lực|hieu luc|báo giá|bao gia|ngày|ngay|%)/i;

/**
 * Một dòng câu lệnh thành sản phẩm và số lượng: "2 kem chống nắng", "tủ bếp dưới 3.25 md", "1 bộ bàn ăn".
 * Dòng chiết khấu, hiệu lực thì bỏ; dòng chữ khác không có số vẫn giữ (số lượng 1) để không mất dòng nào:
 * không khớp sản phẩm thì hiện trong danh sách chưa tìm thấy.
 */
function parseQuoteLine(seg: string): { name: string; quantity: number } | null {
  if (!seg || NOT_ITEM.test(seg)) return null;
  const lead = seg.match(LEAD);
  // Số quá lớn (SĐT, mã) không phải số lượng
  if (lead && /\p{L}/u.test(lead[2]!) && Number(lead[1]) <= 100_000) return { name: lead[2]!.trim(), quantity: Number(lead[1]) };
  const trail = seg.match(TRAIL);
  if (trail && Number(trail[2]) <= 100_000) return { name: trail[1]!.trim(), quantity: Number(trail[2]) };
  return /\p{L}{2}/u.test(seg) ? { name: seg, quantity: 1 } : null;
}

/**
 * A4 giả lập: tách câu lệnh tạo việc kiểu "gọi lại chị Lan 3h chiều mai báo giá sofa, gấp".
 * Hiểu hôm nay, mai, ngày kia, giờ (sáng, chiều, tối), loại việc theo động từ, khách sau "anh/chị...". LLM thật hiểu câu tự do hơn.
 */
export function taskDraftDemo(req: ChatRequest): Message {
  const text = (req.messages.find((m) => m.role === 'user')?.content ?? '').trim();
  const low = text.toLowerCase();
  const nowM = req.messages[0]!.content.match(/(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/);
  const today = nowM ? `${nowM[3]}-${nowM[2]}-${nowM[1]}` : new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  const nowMin = nowM ? Number(nowM[4]) * 60 + Number(nowM[5]) : 0;
  let days: number | null = /ngày kia|ngay kia|\bmốt\b/.test(low) ? 2 : /\bmai\b/.test(low) ? 1 : /hôm nay|hom nay|chiều nay|sáng nay|tối nay/.test(low) ? 0 : null;
  const hm = low.match(/(\d{1,2})\s*(?:h|giờ|gio)(?:\s*(\d{1,2}))?/);
  let hour = hm ? Number(hm[1]) : /chiều|chieu/.test(low) ? 14 : /tối|toi\b/.test(low) ? 19 : /sáng|sang\b/.test(low) ? 9 : null;
  const minute = hm?.[2] ? Number(hm[2]) : 0;
  if (hour !== null && hour < 12 && /chiều|chieu|tối/.test(low)) hour += 12;
  if (hour === null && days !== null) hour = 9;
  if (hour !== null && days === null) days = hour * 60 + minute > nowMin ? 0 : 1;
  const due = days === null || hour === null ? null
    : new Date(new Date(`${today}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+07:00`).getTime() + days * 86_400_000);
  const dueAt = due ? `${new Date(due.getTime() + 7 * 3_600_000).toISOString().slice(0, 16)}+07:00` : null;
  const type = /báo giá|bao gia/.test(low) && /gửi|gui/.test(low) ? 'send_quote' : /gọi|goi\b|call/.test(low) ? 'call' : /nhắn|nhan tin|zalo/.test(low) ? 'message'
    : /gặp|gap\b|hẹn|hen\b/.test(low) ? 'meeting' : /giao|lắp|lap dat/.test(low) ? 'delivery' : null;
  const customer = text.match(/\b(anh|chị|chi|cô|chú|em|bác|ông|bà)\s+(\p{Lu}[\p{L}\d]*(?:\s+\p{Lu}[\p{L}\d]*)*)/u);
  const assignee = text.match(/giao\s+(?:cho\s+)?(?:anh|chị|em|bạn)?\s*(\p{Lu}[\p{L}]*)/u)?.[1] ?? null;
  const phone = text.match(/<PHONE_\d+>|(?:\+?84|0)\d{9,10}/)?.[0] ?? null;
  const priority = /gấp|khẩn|urgent/.test(low) ? 'urgent' : /quan trọng|ưu tiên/.test(low) ? 'high' : 'normal';
  const title = text.replace(/,?\s*(gấp|khẩn)\b/gi, '').replace(/,?\s*giao\s+(cho\s+)?\S+.*$/i, '').trim();
  return reply(JSON.stringify({ title: title.charAt(0).toUpperCase() + title.slice(1), customer: customer ? `${customer[1]} ${customer[2]}` : null, phone, dueAt, type, priority, assignee }));
}

/** A4 giả lập: tóm tắt bằng tin cuối của khách và lý do chuyển người. */
function inboxSummaryDemo(req: ChatRequest): Message {
  const text = req.messages.find((m) => m.role === 'user')?.content ?? '';
  const lastCustomer = text.split('\n').filter((l) => l.startsWith('Khách:')).pop()?.slice(6).trim() ?? '';
  const reason = text.match(/Lý do chuyển: (.*)/)?.[1];
  return reply([`- Khách nhắn gần nhất: "${lastCustomer.slice(0, 160)}"`, reason ? `- AI chuyển nhân viên vì: ${reason}` : '', '- Việc cần làm: đọc lại hội thoại và trả lời khách sớm'].filter(Boolean).join('\n'));
}

/** A4 giả lập: câu trả lời mẫu theo ý định đơn giản của tin cuối. */
function inboxSuggestDemo(req: ChatRequest): Message {
  const last = (req.messages.find((m) => m.role === 'user')?.content ?? '').split('\n').filter((l) => l.startsWith('Khách:')).pop()?.toLowerCase() ?? '';
  if (/giá|bao nhiêu/.test(last)) return reply('Dạ em gửi anh/chị báo giá ngay ạ. Anh/chị cần số lượng bao nhiêu để em tính chính xác giúp mình ạ?');
  if (/giao|ship/.test(last)) return reply('Dạ bên em giao hàng toàn quốc ạ. Anh/chị cho em xin địa chỉ để em báo phí và thời gian giao nhé.');
  return reply('Dạ em cảm ơn anh/chị đã nhắn tin. Em kiểm tra thông tin và phản hồi anh/chị ngay ạ.');
}

/** A6 giả lập: phân loại theo từ khóa, gợi ý câu trả lời theo loại. */
export function ticketTriageDemo(req: ChatRequest): Message {
  const text = req.messages.find((m) => m.role === 'user')?.content ?? '';
  const t = classifyTicket(text);
  const replies: Record<string, string> = {
    complaint: 'Dạ em thành thật xin lỗi anh/chị vì trải nghiệm chưa tốt. Em đã ghi nhận và chuyển bộ phận phụ trách kiểm tra ngay, trong hôm nay em sẽ báo lại hướng xử lý cho anh/chị ạ.',
    return: 'Dạ em đã nhận yêu cầu trả hàng của anh/chị. Anh/chị giữ giúp em sản phẩm còn nguyên tem, em sẽ báo lại cách gửi trả và thời gian xử lý ạ.',
    exchange: 'Dạ em đã nhận yêu cầu đổi hàng. Anh/chị cho em xin mẫu hoặc size muốn đổi, em kiểm tra hàng và báo lại ngay ạ.',
    refund: 'Dạ em đã ghi nhận yêu cầu hoàn tiền của anh/chị. Em chuyển bộ phận kế toán kiểm tra đơn và báo lại số tiền, thời gian hoàn ạ.',
    warranty: 'Dạ em đã ghi nhận yêu cầu bảo hành. Anh/chị gửi giúp em ảnh hoặc video tình trạng sản phẩm để kỹ thuật kiểm tra nhé ạ.',
    question: 'Dạ em cảm ơn anh/chị đã hỏi. Em kiểm tra thông tin và trả lời anh/chị ngay ạ.',
    other: 'Dạ em đã ghi nhận yêu cầu của anh/chị và sẽ phản hồi sớm nhất ạ.',
  };
  const subject = text.match(/Tiêu đề: (.*)/)?.[1] ?? '';
  return reply(JSON.stringify({ kind: t.kind, priority: t.priority, category: t.category, summary: subject.slice(0, 200), suggestedReply: replies[t.kind], reasons: t.reasons }));
}
