import { describe, expect, it } from 'vitest';
import { taskDraftPrompt } from '@crm/agent-core';
import { taskDraftDemo } from '../src/demo-script';

const ask = (text: string, now = 'Thứ Bảy 05/12/2026 13:30') => JSON.parse(taskDraftDemo({ tenantId: 't', task: 'extract', messages: [{ role: 'system', content: taskDraftPrompt(now) }, { role: 'user', content: text }] }).content);

describe('A4 giả lập: tạo việc bằng câu lệnh', () => {
  it('hiểu ngày, giờ chiều, loại việc, khách, độ gấp, người được giao', () => {
    expect(ask('Gọi lại chị Lan 3h chiều mai về báo giá sofa, gấp')).toMatchObject({ customer: 'chị Lan', dueAt: '2026-12-06T15:00+07:00', type: 'call', priority: 'urgent' });
    expect(ask('nhắn tin anh Minh sáng mai giao cho Quyên')).toMatchObject({ customer: 'anh Minh', dueAt: '2026-12-06T09:00+07:00', type: 'message', assignee: 'Quyên', title: 'Nhắn tin anh Minh sáng mai' });
    // Giờ đã qua trong ngày thì hiểu là ngày mai
    expect(ask('gặp chú Ba 9h')).toMatchObject({ dueAt: '2026-12-06T09:00+07:00', type: 'meeting' });
    expect(ask('gửi báo giá cho cô Hạnh')).toMatchObject({ dueAt: null, type: 'send_quote' });
  });
});
