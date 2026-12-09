import { useState } from 'react'
import { Alert, Button, Card, Col, Input, Modal, Row, Select, Space, Statistic } from 'antd'
import { PhoneOutlined, SettingOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { ListPage, useServerList, type ListColumn } from '../templates'
import { dt, StatusTag } from '../format'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'
import { CALL_STATUS, CallButton, DIRECTION, duration, openCallPopup, type Call, type Setup } from './calls/shared'

type Stat = { userId: string | null; userName: string | null; total: number; inbound: number; outbound: number; missed: number; talkSec: number }

/** M15: lịch sử cuộc gọi (CDR), gọi nhanh theo số, máy nhánh của tôi, thống kê hôm nay. */
export default function Calls() {
  const { me } = useAuth()
  const setup = useLoad<Setup>('/calls/setup')
  const today = dayjs().startOf('day')
  const stats = useLoad<Stat[]>('/calls/stats', { from: today.toISOString(), to: today.add(1, 'day').toISOString() })
  const list = useServerList<Call>('/calls', { filters: ['direction', 'status', 'mine'] })
  useRealtime((e) => { if (e.type.startsWith('voice.call.')) { void list.reload(); void stats.reload() } })
  const p = list.params
  const [ext, setExt] = useState<string | null>(null)
  const [dialNo, setDialNo] = useState('')
  const [simOpen, setSimOpen] = useState(false)
  const reply = can(me, 'conversation:reply')
  const sum = (stats.data ?? []).reduce((a, s) => ({ total: a.total + s.total, missed: a.missed + s.missed, talk: a.talk + s.talkSec }), { total: 0, missed: 0, talk: 0 })

  const saveExt = async () => {
    if (await call(api.put('/me/extension', { extension: ext || null }), 'Đã lưu máy nhánh')) { setExt(null); void setup.reload() }
  }
  const columns: ListColumn<Call>[] = [
    { key: 'started_at', title: 'Thời gian', dataIndex: 'started_at', width: 150, sortable: true, render: dt },
    { key: 'dir', title: 'Chiều', width: 90, render: (_, c) => DIRECTION[c.direction] },
    { key: 'phone', title: 'Số khách', width: 130, dataIndex: 'customer_phone' },
    { key: 'contact', title: 'Khách', width: 180, render: (_, c) => c.contact_id ? <Link to={`/contacts/${c.contact_id}`}>{c.contact_name}</Link> : '—' },
    { key: 'status', title: 'Trạng thái', width: 130, render: (_, c) => <StatusTag map={CALL_STATUS} value={c.status} /> },
    { key: 'duration_sec', title: 'Thời lượng', dataIndex: 'duration_sec', width: 100, sortable: true, render: (v) => duration(v) },
    { key: 'user', title: 'Nhân viên', width: 150, render: (_, c) => c.user_name ?? (c.extension ? `Máy nhánh ${c.extension}` : '—') },
    { key: 'note', title: 'Kết quả, ghi chú', width: 220, render: (_, c) => <div className="call-log-note">{c.error ?? ([c.outcome, c.note].filter(Boolean).join(': ') || '—')}</div> },
    { key: 'rec', title: 'Ghi âm', width: 80, render: (_, c) => c.recording_url ? <a href={c.recording_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Nghe</a> : '—' },
    { key: 'act', width: 90, render: (_, c) => reply && <span onClick={(e) => e.stopPropagation()}><CallButton size="small" contactId={c.contact_id ?? undefined} phone={c.customer_phone} label="Gọi lại" /></span> },
  ]
  const s = setup.data
  return (
    <>
      <ListPage<Call> title="Cuộc gọi" sub={s ? `Tổng đài: ${s.adapterName}` : undefined} gridKey="calls" horizontalScroll list={list} columns={columns} searchPlaceholder="Tìm theo SĐT hoặc tên khách"
        onRowClick={openCallPopup}
        actions={<>
          {s?.mock && reply && <Button onClick={() => setSimOpen(true)}>Giả lập cuộc gọi đến</Button>}
          {can(me, 'integration:configure') && <Link to="/integrations?view=advanced"><Button icon={<SettingOutlined />}>Nối tổng đài</Button></Link>}
        </>}
        filters={<>
          <Select style={{ width: 120 }} allowClear placeholder="Chiều gọi" value={p.direction} onChange={(v) => list.set({ direction: v })}
            options={[{ value: 'inbound', label: 'Gọi đến' }, { value: 'outbound', label: 'Gọi đi' }]} />
          <Select style={{ width: 140 }} allowClear placeholder="Trạng thái" value={p.status} onChange={(v) => list.set({ status: v })}
            options={Object.entries(CALL_STATUS).map(([value, [label]]) => ({ value, label }))} />
          <Select style={{ width: 130 }} value={p.mine ?? 'false'} onChange={(v) => list.set({ mine: v === 'true' ? 'true' : null })}
            options={[{ value: 'false', label: 'Mọi cuộc gọi' }, { value: 'true', label: 'Của tôi' }]} />
        </>}
        above={<>
          {s?.mock && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Tổng đài đang chạy giả lập: bấm Gọi hoặc Giả lập cuộc gọi đến để thử popup, ghi chú và việc gọi lại. Nối tổng đài thật ở trang Tích hợp." />}
          <Row gutter={12} style={{ marginBottom: 12 }}>
            <Col xs={24} md={8}><Card size="small" className="call-ext">
              <div style={{ marginBottom: 6, color: 'var(--muted)' }}>Máy nhánh của tôi</div>
              {ext === null
                ? <Space><b data-testid="my-ext">{s?.extension ?? 'Chưa có'}</b><Button size="small" onClick={() => setExt(s?.extension ?? '')}>Sửa</Button></Space>
                : <Space.Compact><Input aria-label="Máy nhánh" value={ext} onChange={(e) => setExt(e.target.value)} maxLength={20} style={{ width: 120 }} placeholder="Ví dụ 101" onPressEnter={saveExt} /><Button type="primary" onClick={saveExt}>Lưu</Button><Button onClick={() => setExt(null)}>Hủy</Button></Space.Compact>}
            </Card></Col>
            <Col xs={24} md={8}><Card size="small">
              <div style={{ marginBottom: 6, color: 'var(--muted)' }}>Gọi nhanh</div>
              <Space.Compact style={{ width: '100%' }}>
                <Input aria-label="Số cần gọi" value={dialNo} onChange={(e) => setDialNo(e.target.value)} placeholder="Nhập số điện thoại" maxLength={20} />
                {dialNo.trim().length >= 3 ? <CallButton phone={dialNo.trim()} /> : <Button icon={<PhoneOutlined />} disabled>Gọi</Button>}
              </Space.Compact>
            </Card></Col>
            <Col xs={24} md={8}><Card size="small"><Space size={24}>
              <Statistic title="Hôm nay" value={sum.total} />
              <Statistic title="Nhỡ" value={sum.missed} styles={sum.missed ? { content: { color: 'var(--err)' } } : undefined} />
              <Statistic title="Thời gian nói" value={duration(sum.talk)} />
            </Space></Card></Col>
          </Row>
        </>} />
      <SimulateModal open={simOpen} onClose={() => setSimOpen(false)} />
    </>
  )
}

function SimulateModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [phone, setPhone] = useState('0901234567')
  const go = async () => {
    const c = await call<Call>(api.post('/calls/simulate', { phone, type: 'started', direction: 'inbound' }))
    if (c) { openCallPopup(c); onClose() }
  }
  return (
    <Modal open={open} onCancel={onClose} onOk={go} okText="Giả lập cuộc gọi đến" title="Giả lập khách gọi đến" destroyOnHidden>
      <p>Tổng đài giả lập sẽ báo một cuộc gọi đến máy nhánh của bạn. Số đã có trong danh bạ thì popup hiện thông tin khách; số lạ thì tạo hồ sơ mới.</p>
      <Input aria-label="Số khách gọi" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
    </Modal>
  )
}
