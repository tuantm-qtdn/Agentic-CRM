import { useMemo, useState } from 'react'
import { Alert, Button, DatePicker, Descriptions, Drawer, Empty, Form, Input, InputNumber, Modal, Radio, Segmented, Select, Space, Spin, Switch, Table, Tag, Typography } from 'antd'
import { CalendarOutlined, LeftOutlined, PlusOutlined, RightOutlined, SettingOutlined, BellOutlined, LinkOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import dayjs, { type Dayjs } from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'
import { api, API_URL, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { ContactSelect, FormDrawer } from '../templates'
import { dt, StatusTag, tenantTimezone } from '../format'
import { useLoad } from '../useLoad'
import { message } from '../feedback'
import { useTaskMeta } from './tasks/shared'
import { CustomFieldsCard } from '../data/customFields'
import { CreateCustomInputs, customForCreate } from '../data/customFields'
import { BrandLabel } from '../components/BrandLogo'

dayjs.extend(utc)
dayjs.extend(timezone)

const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

export const APPT_STATUS: Record<string, [string, string]> = {
  booked: ['Đã đặt', 'blue'], confirmed: ['Khách xác nhận', 'cyan'], checked_in: ['Khách đã đến', 'gold'], done: ['Xong', 'green'], no_show: ['Không đến', 'red'], cancelled: ['Đã hủy', 'default'],
}
const NOTICE_STATUS: Record<string, [string, string]> = { queued: ['Chờ gửi', 'processing'], sent: ['Đã gửi', 'success'], failed: ['Lỗi', 'error'], skipped: ['Bỏ qua', 'default'] }
type Appt = { custom?: Record<string, unknown>;
  id: string; title: string; starts_at: string; ends_at: string; status: string; staff_id: string | null; staff_name: string | null; contact_id: string; contact_name: string
  contact_phone: string | null; type_id: string | null; type_name: string | null; type_color: string | null; type_outcomes: string[] | null; note: string | null; outcome: string | null
  cancel_reason: string | null; source: string; notifications?: { id: string; channel: string; status: string; provider: string | null; error: string | null; created_at: string; params: Record<string, string> }[]
}
type Settings = { timezone?: string; businessHours?: Partial<Record<string, [string, string]>>; appointments: { allowOverlap: boolean; slotMinutes: number; dayStart: string; dayEnd: string }; customerReminders: { enabled: boolean; channel: 'zns' | 'sms'; template: string; beforeMinutes: number[] }; morningSummary: { enabled: boolean; hour: number } }

const HOUR_PX = 56
const hm = (s: string) => { const [h, m] = s.split(':').map(Number); return h! * 60 + m! }

/** Lịch hẹn (M7): xem theo ngày (cột từng nhân viên) hoặc tuần, bấm ô trống để đặt nhanh, bấm lịch để đổi trạng thái. */
export default function Calendar() {
  const { me } = useAuth()
  const [sp, setSp] = useSearchParams()
  const settings = useLoad<Settings>('/work-settings')
  // N2: lịch theo múi giờ cửa hàng (nhân viên mở trình duyệt ở múi giờ khác vẫn thấy đúng giờ hẹn)
  const tz = settings.data?.timezone ?? tenantTimezone()
  const at = (v?: string | Dayjs) => dayjs(v).tz(tz)
  const day = sp.get('d') ? dayjs.tz(sp.get('d')!, tz) : at()
  const view = sp.get('v') === 'week' ? 'week' : 'day'
  const openId = sp.get('open')
  const set = (patch: Record<string, string | null>) => setSp((prev) => { const n = new URLSearchParams(prev); for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k) } return n }, { replace: true })
  const from = view === 'week' ? day.startOf('week') : day.startOf('day')
  const to = from.add(view === 'week' ? 7 : 1, 'day')
  const { data, loading, error, reload } = useLoad<Appt[]>('/appointments', { from: from.toISOString(), to: to.toISOString() })
  const meta = useTaskMeta()
  const [book, setBook] = useState<{ staffId?: string | null; startsAt?: Dayjs } | null>(null)
  const [setOpen, setSetOpen] = useState<'shop' | 'me' | null>(null)
  const s = settings.data?.appointments ?? { dayStart: '08:00', dayEnd: '20:00', slotMinutes: 30, allowOverlap: false }
  // K5: khung lịch theo giờ mở cửa của cửa hàng (theo ngành nếu chưa cài); ngày nghỉ thì theo cài đặt lịch hẹn
  const openOf = (d: Dayjs) => settings.data?.businessHours?.[DOW[d.day()]!]
  const shown = view === 'week' ? Array.from({ length: 7 }, (_, i) => openOf(from.add(i, 'day'))).filter(Boolean) as [string, string][] : [openOf(day)].filter(Boolean) as [string, string][]
  // Khung lịch làm tròn ra giờ chẵn để vạch giờ khớp nhãn (mở cửa 07:30 thì khung bắt đầu 07:00)
  const startMin = Math.floor((shown.length ? Math.min(...shown.map((x) => hm(x[0]))) : hm(s.dayStart)) / 60) * 60
  const endMin = Math.ceil((shown.length ? Math.max(...shown.map((x) => hm(x[1]))) : hm(s.dayEnd)) / 60) * 60
  /** Ô trống gần nhất sau bây giờ (trong giờ mở cửa) của nhân viên đang đăng nhập; ngày khác thì giờ mở cửa ngày đó */
  const nextFree = () => {
    const slot = s.slotMinutes
    const open = openOf(day) ?? [s.dayStart, s.dayEnd]
    let t = day.startOf('day').add(hm(open[0]), 'minute')
    const close = day.startOf('day').add(hm(open[1]), 'minute')
    const now = at()
    if (day.format('YYYY-MM-DD') === now.format('YYYY-MM-DD') && now.isAfter(t)) t = now.startOf('minute').add(slot - (now.minute() % slot), 'minute').second(0)
    const mine = (data ?? []).filter((a) => a.staff_id === me?.userId && a.status !== 'cancelled')
    for (let i = 0; i < 200 && t.isBefore(close); i++, t = t.add(slot, 'minute')) {
      const end = t.add(slot, 'minute')
      if (!mine.some((a) => dayjs(a.starts_at).isBefore(end) && dayjs(a.ends_at).isAfter(t))) return t
    }
    return t
  }
  const myStaffId = meta.people.users.some((u) => u.id === me?.userId) ? me!.userId : undefined
  const edit = can(me, 'task:write')

  const columns = useMemo(() => {
    if (view === 'week') return Array.from({ length: 7 }, (_, i) => ({ key: from.add(i, 'day').format('YYYY-MM-DD'), label: from.add(i, 'day').format('dd DD/MM'), date: from.add(i, 'day'), staffId: undefined as string | null | undefined }))
    const staff = meta.people.users.map((u) => ({ key: u.id, label: u.full_name, date: from, staffId: u.id as string | null | undefined }))
    const hasUnassigned = (data ?? []).some((a) => !a.staff_id)
    return [...staff, ...(hasUnassigned ? [{ key: 'none', label: 'Chưa giao', date: from, staffId: null }] : [])]
  }, [view, from.valueOf(), tz, meta.people.users, data]) // eslint-disable-line react-hooks/exhaustive-deps

  const inCol = (a: Appt, c: (typeof columns)[number]) => view === 'week' ? at(a.starts_at).format('YYYY-MM-DD') === c.key : c.staffId === null ? !a.staff_id : a.staff_id === c.staffId
  const hours = Array.from({ length: Math.ceil((endMin - startMin) / 60) }, (_, i) => startMin + i * 60)
  const height = ((endMin - startMin) / 60) * HOUR_PX

  return (
    <>
      <PageTitle title="Lịch hẹn" sub="Bấm vào ô trống để đặt lịch nhanh; bấm một lịch để báo khách đến, xong, dời giờ"
        extra={<>
          <Button icon={<LeftOutlined />} onClick={() => set({ d: day.subtract(view === 'week' ? 7 : 1, 'day').format('YYYY-MM-DD') })} aria-label="Trước" />
          <DatePicker value={day} allowClear={false} format="DD/MM/YYYY" onChange={(v) => v && set({ d: v.format('YYYY-MM-DD') })} />
          <Button icon={<RightOutlined />} onClick={() => set({ d: day.add(view === 'week' ? 7 : 1, 'day').format('YYYY-MM-DD') })} aria-label="Sau" />
          <Button onClick={() => set({ d: null })}>Hôm nay</Button>
          <Segmented value={view} onChange={(v) => set({ v: v === 'week' ? 'week' : null })} options={[{ value: 'day', label: 'Ngày (theo nhân viên)' }, { value: 'week', label: 'Tuần' }]} />
          <Button icon={<BellOutlined />} onClick={() => setSetOpen('me')}>Nhắc của tôi</Button>
          {can(me, 'settings:manage') && <Button icon={<SettingOutlined />} onClick={() => setSetOpen('shop')}>Cài đặt</Button>}
          {edit && <Button type="primary" icon={<PlusOutlined />} onClick={() => setBook({ staffId: myStaffId, startsAt: nextFree() })}>Đặt lịch</Button>}
        </>} />
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} />}
      <Spin spinning={loading}>
        {!columns.length ? <Empty description="Chưa có nhân viên" /> : (
          <div className="cal-grid" style={{ display: 'flex', overflowX: 'auto', border: '1px solid var(--border, #f0f0f0)', borderRadius: 8 }}>
            <div style={{ width: 56, flex: 'none', borderRight: '1px solid var(--border, #f0f0f0)' }}>
              <div style={{ height: 36, borderBottom: '1px solid transparent', boxSizing: 'border-box' }} />
              <div style={{ position: 'relative', height }}>
                {hours.map((m) => <div key={m} style={{ position: 'absolute', top: ((m - startMin) / 60) * HOUR_PX + 2, right: 6, fontSize: 11, color: 'var(--muted)' }}>{String(Math.floor(m / 60)).padStart(2, '0')}:00</div>)}
              </div>
            </div>
            {columns.map((c) => (
              <div key={c.key} className="cal-col" data-col={c.label} style={{ flex: 1, minWidth: 150, borderRight: '1px solid var(--border, #f0f0f0)' }}>
                <div style={{ height: 36, boxSizing: 'border-box', padding: '8px 6px', fontWeight: 600, textAlign: 'center', borderBottom: '1px solid var(--border, #f0f0f0)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.label}</div>
                <div style={{ position: 'relative', height, cursor: edit ? 'copy' : undefined }}
                  onClick={(e) => {
                    if (!edit || (e.target as HTMLElement).closest('.cal-appt')) return
                    const y = e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top
                    const min = startMin + Math.floor((y / HOUR_PX) * 60 / s.slotMinutes) * s.slotMinutes
                    setBook({ staffId: c.staffId, startsAt: c.date.startOf('day').add(min, 'minute') })
                  }}>
                  {hours.map((m) => <div key={m} style={{ position: 'absolute', left: 0, right: 0, top: ((m - startMin) / 60) * HOUR_PX, borderTop: '1px dashed var(--border, #f0f0f0)' }} />)}
                  {(data ?? []).filter((a) => inCol(a, c)).map((a) => {
                    const st = at(a.starts_at), en = at(a.ends_at)
                    const top = Math.max(0, ((st.hour() * 60 + st.minute() - startMin) / 60) * HOUR_PX)
                    const h = Math.max(22, (en.diff(st, 'minute') / 60) * HOUR_PX - 2)
                    const [, color] = APPT_STATUS[a.status] ?? ['', 'blue']
                    return (
                      <div key={a.id} className={`cal-appt cal-appt-${a.status}`} data-testid={`appt-${a.id}`} onClick={() => set({ open: a.id })}
                        style={{ position: 'absolute', left: 3, right: 3, top, height: h, overflow: 'hidden', borderRadius: 6, padding: '2px 6px', fontSize: 12, cursor: 'pointer',
                          background: `var(--ant-color-${color === 'default' ? 'fill' : color}-bg, #e6f4ff)`, borderLeft: `3px solid var(--ant-${color === 'default' ? 'color-border' : color}-6, #1677ff)`, opacity: a.status === 'cancelled' ? 0.5 : 1 }}>
                        <div style={{ fontWeight: 600 }}>{st.format('HH:mm')} {a.contact_name}</div>
                        <div style={{ color: 'var(--muted)' }}>{a.type_name ?? a.title}{view === 'week' && a.staff_name ? ` · ${a.staff_name}` : ''}</div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </Spin>
      <BookDrawer open={!!book} init={book} meta={meta} onClose={() => setBook(null)} onDone={reload} />
      <ApptDrawer id={openId} meta={meta} onClose={() => set({ open: null })} onChanged={reload} />
      {settings.data && <ShopSettings open={setOpen === 'shop'} value={settings.data} onClose={() => setSetOpen(null)} onDone={settings.reload} />}
      <MyPrefs open={setOpen === 'me'} onClose={() => setSetOpen(null)} />
    </>
  )
}

function BookDrawer({ open, init, meta, onClose, onDone }: { open: boolean; init: { staffId?: string | null; startsAt?: Dayjs } | null; meta: ReturnType<typeof useTaskMeta>; onClose: () => void; onDone: () => void }) {
  const types = meta.types.filter((t) => t.is_appointment)
  return (
    <FormDrawer open={open} title="Đặt lịch hẹn" onClose={onClose} okText="Đặt lịch"
      initialValues={{ staffId: init?.staffId ?? undefined, startsAt: init?.startsAt, typeId: types[0]?.id }}
      onSubmit={async (v: any) => {
        await api.post('/appointments', { contactId: v.contactId, typeId: v.typeId ?? null, staffId: v.staffId ?? null, startsAt: v.startsAt.toISOString(), durationMinutes: v.durationMinutes ?? undefined, note: v.note || null, custom: customForCreate(v.custom) })
        message.success('Đã đặt lịch')
        onDone()
      }}>
      <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách' }]}><ContactSelect placeholder="Tìm tên hoặc SĐT" /></Form.Item>
      <Form.Item name="typeId" label="Dịch vụ, loại lịch">
        <Select allowClear options={(types.length ? types : meta.types).map((t) => ({ value: t.id, label: t.default_minutes ? `${t.name} (${t.default_minutes} phút)` : t.name }))} />
      </Form.Item>
      <Form.Item name="startsAt" label="Giờ hẹn" rules={[{ required: true, message: 'Chọn giờ' }]}><DatePicker showTime={{ format: 'HH:mm', minuteStep: 5 }} format="DD/MM/YYYY HH:mm" style={{ width: '100%' }} /></Form.Item>
      {/* K5: cảnh báo khi đặt vào giờ đã qua (vẫn cho đặt để ghi lại lịch đã diễn ra) */}
      <Form.Item noStyle shouldUpdate={(a, b) => a.startsAt !== b.startsAt}>
        {({ getFieldValue }) => { const v = getFieldValue('startsAt') as Dayjs | undefined; return v && v.isBefore(dayjs()) ? <Alert type="warning" showIcon className="book-past-warning" style={{ marginBottom: 16 }} title={`Giờ hẹn ${v.format('HH:mm DD/MM')} đã qua. Kiểm tra lại nếu đây là lịch mới.`} /> : null }}
      </Form.Item>
      <Form.Item name="durationMinutes" label="Thời lượng (phút)" extra="Để trống thì theo loại lịch, mặc định 60 phút"><InputNumber min={5} max={1440} style={{ width: '100%' }} /></Form.Item>
      <Form.Item name="staffId" label="Nhân viên tiếp"><Select allowClear showSearch optionFilterProp="label" options={meta.people.users.map((u) => ({ value: u.id, label: u.full_name }))} /></Form.Item>
      <CreateCustomInputs entity="appointment" />
      <Form.Item name="note" label="Ghi chú"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
    </FormDrawer>
  )
}

function ApptDrawer({ id, meta, onClose, onChanged }: { id: string | null; meta: ReturnType<typeof useTaskMeta>; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const { data: a, loading, reload } = useLoad<Appt>(id ? `/appointments/${id}` : null)
  const [ask, setAsk] = useState<'done' | 'cancelled' | null>(null)
  const [form] = Form.useForm()
  const edit = can(me, 'task:write')
  const changed = () => { void reload(); onChanged() }
  const status = (s: string, extra: Record<string, unknown> = {}, msg = 'Đã cập nhật') => call(api.post(`/appointments/${a!.id}/status`, { status: s, ...extra }), msg).then((r) => { if (r) changed(); return r })
  const patch = (body: Record<string, unknown>, msg: string) => call(api.patch(`/appointments/${a!.id}`, body), msg).then((r) => r && changed())
  const upcoming = a && (a.status === 'booked' || a.status === 'confirmed')
  const submitAsk = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    if (await status(ask!, ask === 'done' ? { outcome: v.outcome ?? null } : { reason: v.reason }, ask === 'done' ? 'Đã xong lịch' : 'Đã hủy lịch')) setAsk(null)
  }
  return (
    <Drawer open={!!id} onClose={onClose} size={520} title={a?.title ?? 'Lịch hẹn'} destroyOnHidden
      extra={a && edit && <Space wrap>
        {a.status === 'booked' && <Button onClick={() => status('confirmed', {}, 'Khách đã xác nhận')}>Khách xác nhận</Button>}
        {upcoming && <Button type="primary" onClick={() => status('checked_in', {}, 'Đã ghi khách đến')}>Khách đến</Button>}
        {(upcoming || a.status === 'checked_in') && <Button onClick={() => setAsk('done')}>Xong</Button>}
        {upcoming && <Button danger onClick={() => status('no_show', {}, 'Đã ghi khách không đến')}>Không đến</Button>}
        {upcoming && <Button onClick={() => setAsk('cancelled')}>Hủy lịch</Button>}
        {(a.status === 'cancelled' || a.status === 'no_show') && <Button onClick={() => status('booked', {}, 'Đã đặt lại')}>Đặt lại</Button>}
      </Space>}>
      {loading && !a ? <Spin /> : a ? <>
        <Descriptions column={1} size="small" items={[
          { label: 'Trạng thái', children: <Space><StatusTag map={APPT_STATUS} value={a.status} />{a.outcome && <Tag color="green">{a.outcome}</Tag>}</Space> },
          { label: 'Khách', children: <Link to={`/contacts/${a.contact_id}`}>{a.contact_name}{a.contact_phone ? ` · ${a.contact_phone}` : ''}</Link> },
          { label: 'Giờ hẹn', children: edit && upcoming ? <DatePicker size="small" showTime={{ format: 'HH:mm', minuteStep: 5 }} format="DD/MM/YYYY HH:mm" value={dayjs(a.starts_at)} allowClear={false}
            onChange={(v) => v && patch({ startsAt: v.toISOString() }, 'Đã dời lịch')} /> : `${dt(a.starts_at)} đến ${dayjs(a.ends_at).format('HH:mm')}` },
          { label: 'Nhân viên', children: edit && upcoming ? <Select size="small" style={{ width: 220 }} allowClear showSearch optionFilterProp="label" value={a.staff_id ?? undefined} placeholder="Chưa giao"
            options={meta.people.users.map((u) => ({ value: u.id, label: u.full_name }))} onChange={(v) => patch({ staffId: v ?? null }, 'Đã đổi nhân viên')} /> : (a.staff_name ?? '—') },
          { label: 'Loại', children: a.type_name ?? '—' },
          ...(a.note ? [{ label: 'Ghi chú', children: a.note }] : []),
          ...(a.cancel_reason ? [{ label: 'Lý do hủy', children: a.cancel_reason }] : []),
        ]} />
        <CustomFieldsCard entity="appointment" recordId={a.id} values={a.custom} saveUrl={`/appointments/${a.id}`} canWrite={!!(edit)} onSaved={changed} />
        <h4 style={{ marginTop: 16 }}>Tin nhắc khách</h4>
        <Table size="small" rowKey="id" pagination={false} dataSource={a.notifications ?? []} locale={{ emptyText: 'Chưa gửi tin nào' }}
          columns={[
            { key: 'at', title: 'Lúc', dataIndex: 'created_at', width: 130, render: dt },
            { key: 'ch', title: 'Kênh', dataIndex: 'channel', width: 70, render: (v) => v.toUpperCase() },
            { key: 'st', title: 'Trạng thái', render: (_, n) => <Space size={4}><StatusTag map={NOTICE_STATUS} value={n.status} />{n.provider?.startsWith('mock') && <Tag color="orange">Giả lập</Tag>}</Space> },
            { key: 'err', title: 'Ghi chú', dataIndex: 'error', render: (v) => v ?? '' },
          ]} />
        <Modal open={!!ask} title={ask === 'done' ? 'Xong lịch hẹn' : 'Hủy lịch hẹn'} okText={ask === 'done' ? 'Xong' : 'Hủy lịch'} cancelText="Đóng" onOk={submitAsk} onCancel={() => setAsk(null)} destroyOnHidden>
          <Form form={form} layout="vertical" preserve={false}>
            {ask === 'done' && !!a.type_outcomes?.length && <Form.Item name="outcome" label="Kết quả"><Radio.Group options={a.type_outcomes.map((o) => ({ value: o, label: o }))} /></Form.Item>}
            {ask === 'cancelled' && <Form.Item name="reason" label="Lý do hủy" rules={[{ required: true, message: 'Ghi lý do hủy' }]}><Input.TextArea rows={2} autoFocus /></Form.Item>}
          </Form>
        </Modal>
      </> : null}
    </Drawer>
  )
}

function ShopSettings({ open, value, onClose, onDone }: { open: boolean; value: Settings; onClose: () => void; onDone: () => void }) {
  return (
    <FormDrawer open={open} title="Cài đặt lịch hẹn và nhắc" onClose={onClose}
      initialValues={{ ...value, customerReminders: { ...value.customerReminders, beforeMinutes: value.customerReminders.beforeMinutes.map(String) } }}
      onSubmit={async (v: any) => {
        await api.put('/work-settings', { ...v, customerReminders: { ...value.customerReminders, ...v.customerReminders, beforeMinutes: (v.customerReminders.beforeMinutes ?? []).map(Number).filter((n: number) => n > 0) } })
        message.success('Đã lưu cài đặt'); onDone()
      }}>
      <Typography.Title level={5}>Lịch</Typography.Title>
      <Space wrap>
        <Form.Item name={['appointments', 'dayStart']} label="Giờ mở"><Input style={{ width: 90 }} /></Form.Item>
        <Form.Item name={['appointments', 'dayEnd']} label="Giờ đóng"><Input style={{ width: 90 }} /></Form.Item>
        <Form.Item name={['appointments', 'slotMinutes']} label="Bước đặt (phút)"><InputNumber min={5} max={120} /></Form.Item>
      </Space>
      <Form.Item name={['appointments', 'allowOverlap']} label="Cho một nhân viên nhận lịch trùng giờ" valuePropName="checked"><Switch /></Form.Item>
      <Typography.Title level={5}>Nhắc khách trước giờ hẹn</Typography.Title>
      <Alert type="warning" showIcon style={{ marginBottom: 12 }} title="ZNS chưa kết nối kênh thật: tin được ghi là đã gửi (giả lập), không tới khách. SMS dùng nhà cung cấp SMS ở trang Tích hợp nếu đã cấu hình." />
      <Form.Item name={['customerReminders', 'enabled']} label="Bật nhắc khách" valuePropName="checked"><Switch /></Form.Item>
      <Form.Item name={['customerReminders', 'channel']} label="Kênh"><Radio.Group options={[{ value: 'zns', label: <BrandLabel id="zns" size={14}>Zalo ZNS</BrandLabel> }, { value: 'sms', label: <BrandLabel id="sms" size={14}>SMS</BrandLabel> }]} /></Form.Item>
      <Form.Item name={['customerReminders', 'beforeMinutes']} label="Nhắc trước (phút)" extra="Loại lịch có mốc nhắc riêng thì theo loại">
        <Select mode="tags" tokenSeparators={[',', ' ']} options={['60', '120', '1440'].map((x) => ({ value: x, label: x }))} />
      </Form.Item>
      <Typography.Title level={5}>Tóm tắt buổi sáng cho nhân viên</Typography.Title>
      <Space>
        <Form.Item name={['morningSummary', 'enabled']} label="Bật" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item name={['morningSummary', 'hour']} label="Lúc (giờ)"><InputNumber min={5} max={11} /></Form.Item>
      </Space>
    </FormDrawer>
  )
}

function MyPrefs({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, reload } = useLoad<{ morningSummary: boolean; taskReminderMinutes: number; appointmentReminderMinutes: number; hasIcal: boolean }>(open ? '/me/notification-prefs' : null)
  const [link, setLink] = useState<string>()
  const makeLink = async () => {
    const r = await call(api.post<{ path: string }>('/me/ical'))
    if (r) { setLink(`${API_URL || window.location.origin}${(r as any).path}`); void reload() }
  }
  return (
    <FormDrawer open={open && !!data} title="Nhắc của tôi" onClose={() => { setLink(undefined); onClose() }} initialValues={data}
      onSubmit={async (v: any) => { await api.put('/me/notification-prefs', v); message.success('Đã lưu') }}>
      <Form.Item name="morningSummary" label="Nhận tóm tắt buổi sáng" valuePropName="checked"><Switch /></Form.Item>
      <Form.Item name="taskReminderMinutes" label="Nhắc việc trước hạn (phút)"><InputNumber min={0} max={1440} /></Form.Item>
      <Form.Item name="appointmentReminderMinutes" label="Nhắc lịch hẹn trước (phút)"><InputNumber min={0} max={1440} /></Form.Item>
      <Typography.Title level={5}><CalendarOutlined /> Lịch iCal</Typography.Title>
      <p style={{ color: 'var(--muted)' }}>Thêm link này vào Google Calendar hoặc Lịch trên điện thoại để thấy lịch hẹn, việc của bạn. Link chỉ của riêng bạn, tạo lại thì link cũ hết hiệu lực.</p>
      <Space orientation="vertical" style={{ width: "100%" }}>
        <Button icon={<LinkOutlined />} onClick={makeLink}>{data?.hasIcal ? 'Tạo lại link' : 'Tạo link'}</Button>
        {link && <Typography.Paragraph copyable className="ical-link" style={{ wordBreak: 'break-all' }}>{link}</Typography.Paragraph>}
        {data?.hasIcal && <Button danger size="small" onClick={() => call(api.delete('/me/ical'), 'Đã tắt link').then(() => { setLink(undefined); void reload() })}>Tắt link</Button>}
      </Space>
    </FormDrawer>
  )
}
