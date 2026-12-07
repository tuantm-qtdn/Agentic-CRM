import { useMemo, useState } from 'react'
import { Button, Card, Col, Form, Input, Modal, Row, Segmented, Select, Space, Tag, Typography, Upload } from 'antd'
import { ApartmentOutlined, HistoryOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { Kpi, PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, num, StatusTag } from '../../format'
import { useLoad } from '../../useLoad'
import { message } from '../../feedback'
import { WF_STATUS, type Catalog } from '../../automation/model'

const GROUP_LABEL: Record<string, string> = { care: 'Chăm sóc', sales: 'Bán hàng', service: 'Hỗ trợ', approval: 'Duyệt' }

/** Thư viện mẫu và tạo mới (WF-01): chọn mẫu hoặc bắt đầu trống với một sự kiện. */
function CreateModal({ open, onClose, catalog }: { open: boolean; onClose: () => void; catalog?: Catalog }) {
  const nav = useNavigate()
  const [pick, setPick] = useState<string>()
  const [name, setName] = useState('')
  const [trigger, setTrigger] = useState('contact.created')
  const [busy, setBusy] = useState(false)
  const tpl = catalog?.templates.find((t) => t.key === pick)
  const create = async () => {
    setBusy(true)
    const r = await call(api.post('/workflows', pick && pick !== 'blank' ? { name: name || tpl?.name, templateKey: pick } : { name, triggerKind: trigger }), 'Đã tạo workflow')
    setBusy(false)
    if (r) { onClose(); nav(`/automation/${r.id}`) }
  }
  return (
    <Modal open={open} onCancel={onClose} title="Tạo workflow" width={860} okText="Tạo và mở trình dựng" cancelText="Thôi" onOk={create} confirmLoading={busy}
      okButtonProps={{ disabled: !pick || (pick === 'blank' && name.trim().length < 2) }} destroyOnHidden>
      <Row gutter={[10, 10]} style={{ maxHeight: '52vh', overflow: 'auto', paddingRight: 4 }}>
        <Col xs={24} md={8}>
          <Card size="small" hoverable onClick={() => setPick('blank')} style={{ height: '100%', borderColor: pick === 'blank' ? 'var(--p)' : undefined }} data-testid="tpl-blank">
            <b>Bắt đầu trống</b><div style={{ color: 'var(--muted)', fontSize: 12.5 }}>Chọn sự kiện kích hoạt rồi tự kéo thả các bước.</div>
          </Card>
        </Col>
        {catalog?.templates.map((t) => (
          <Col xs={24} md={8} key={t.key}>
            <Card size="small" hoverable onClick={() => { setPick(t.key); setName(t.name) }} style={{ height: '100%', borderColor: pick === t.key ? 'var(--p)' : undefined }} data-testid={`tpl-${t.key}`}>
              <Space size={4} style={{ marginBottom: 2 }}><b>{t.name}</b></Space>
              <div><Tag style={{ marginBottom: 4 }}>{GROUP_LABEL[t.group] ?? t.group}</Tag></div>
              <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>{t.description}</div>
            </Card>
          </Col>
        ))}
      </Row>
      {pick && <Form layout="vertical" style={{ marginTop: 14 }}>
        <Form.Item label="Tên workflow" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Ví dụ: Chào khách mới" /></Form.Item>
        {pick === 'blank' && <Form.Item label="Chạy khi"><Select value={trigger} onChange={setTrigger} options={catalog?.triggers.map((t) => ({ value: t.kind, label: t.label }))} /></Form.Item>}
      </Form>}
    </Modal>
  )
}

/** Danh sách workflow (WF-06): trạng thái, số lần chạy 7 ngày, tỷ lệ lỗi. */
export default function Workflows() {
  const { me } = useAuth()
  const nav = useNavigate()
  const [status, setStatus] = useState<string>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const params = useMemo(() => ({ status: status === 'all' ? undefined : status, q: q || undefined, pageSize: 200 }), [status, q])
  const { data, loading, reload } = useLoad<any>('/workflows', params)
  const stats = useLoad<any>('/workflows/stats')
  const catalog = useLoad<Catalog>('/workflows/catalog')
  const manage = can(me, 'workflow:manage')
  const trig = (k: string) => catalog.data?.triggers.find((t) => t.kind === k)?.label ?? k
  const s = stats.data

  const importFile = async (file: File) => {
    try {
      const body = JSON.parse(await file.text())
      const r = await call(api.post('/workflows/import', body), 'Đã nhập workflow')
      if (r) { if (r.needsReview?.length) message.warning('Cần chọn lại người, nhóm, phân khúc hoặc giai đoạn trong các bước'); nav(`/automation/${r.id}`) }
    } catch { message.error('Tệp không đúng định dạng workflow') }
    return false
  }

  return (
    <>
      <PageTitle title="Workflow tự động" sub="Tự động làm việc lặp lại: chào khách mới, chia lead, nhắc chăm sóc, xin duyệt nhiều cấp"
        extra={<>
          <Button icon={<HistoryOutlined />} onClick={() => nav('/automation/runs')}>Lịch sử chạy</Button>
          {can(me, 'settings:manage') && <Upload accept=".json,application/json" showUploadList={false} beforeUpload={importFile}><Button icon={<UploadOutlined />}>Nhập từ tệp</Button></Upload>}
          {manage && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Tạo workflow</Button>}
        </>} />
      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={12} md={6}><Kpi title="Đang bật" value={s?.active} footer={s?.maxActive != null ? `Gói cho phép ${s.maxActive}` : 'Không giới hạn'} /></Col>
        <Col xs={12} md={6}><Kpi title="Lần chạy 7 ngày" value={s?.runs7d} footer={s ? `Tháng này ${num(s.runsThisMonth)}${s.maxRunsMonth != null ? ` / ${num(s.maxRunsMonth)}` : ''}` : undefined} /></Col>
        <Col xs={12} md={6}><Kpi title="Đang lỗi" value={s?.failed} onClick={() => nav('/automation/runs?status=failed')} /></Col>
        <Col xs={12} md={6}><Kpi title="Chờ duyệt" value={s?.waitingApproval} onClick={() => nav('/automation/runs?status=waiting_approval')} /></Col>
      </Row>
      <Space style={{ marginBottom: 12 }} wrap>
        <Segmented value={status} onChange={(v) => setStatus(v as string)} options={[{ value: 'all', label: 'Tất cả' }, { value: 'active', label: 'Đang bật' }, { value: 'paused', label: 'Tạm dừng' }, { value: 'draft', label: 'Nháp' }, { value: 'archived', label: 'Lưu trữ' }]} />
        <Input.Search allowClear placeholder="Tìm theo tên" onSearch={setQ} style={{ width: 240 }} />
      </Space>
      <GridTable gridKey="workflows" rowKey="id" size="small" className="list-table-scroll" tableLayout="auto" scroll={{ x: 'max-content' }} loading={loading} dataSource={data?.items} pagination={false}
        locale={{ emptyText: manage ? 'Chưa có workflow. Bấm “Tạo workflow” để chọn từ 10 mẫu có sẵn.' : 'Chưa có workflow' }}
        onRow={(r: any) => ({ onClick: () => nav(`/automation/${r.id}`), style: { cursor: 'pointer' } })}
        columns={[
          { key: 'name', title: 'Tên', dataIndex: 'name', width: 280, render: (v, r: any) => <div className="workflow-name">
            <ApartmentOutlined /><div><b>{v}</b>{r.description && <div className="workflow-description">{r.description}</div>}</div>
          </div> },
          { key: 'trigger', title: 'Chạy khi', dataIndex: 'trigger_kind', width: 210, render: trig },
          { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 120, render: (v, r: any) => <Space size={4}><StatusTag map={WF_STATUS} value={v} />{r.active_version && <Typography.Text type="secondary" style={{ fontSize: 12 }}>v{r.active_version}</Typography.Text>}</Space> },
          { key: 'runs', title: 'Chạy 7 ngày', dataIndex: 'runs_7d', width: 110, align: 'right', render: (v) => num(v) },
          { key: 'failed', title: 'Lỗi', dataIndex: 'failed_7d', width: 90, align: 'right', render: (v, r: any) => v ? <Typography.Text type="danger">{num(v)} ({num((v / Math.max(r.runs_7d, 1)) * 100, 0)}%)</Typography.Text> : '0' },
          { key: 'open', title: 'Đang dở', dataIndex: 'open_runs', width: 90, align: 'right', render: (v) => num(v) },
          { key: 'updated_at', title: 'Sửa lần cuối', dataIndex: 'updated_at', width: 150, render: dt },
        ]} />
      {open && <CreateModal open={open} onClose={() => { setOpen(false); void reload() }} catalog={catalog.data} />}
    </>
  )
}
