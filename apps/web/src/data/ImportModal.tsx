import { useState } from 'react'
import { message } from '../feedback'
import { Alert, Button, Checkbox, Input, Modal, Select, Space, Statistic, Table, Tag, Upload } from 'antd'
import { DownloadOutlined, InboxOutlined } from '@ant-design/icons'
import { api, download, errorText } from '../api'
import { can, useAuth } from '../auth'
import { LEAD_SOURCES } from '../pages/sales/LeadDrawer'
import { CONSENT_CHANNEL } from './contacts'

type Result = { total: number; created: number; updated: number; errors: number; dryRun: boolean; rows: { row: number; action: 'create' | 'update' | 'error'; fullName?: string; phone?: string | null; message?: string }[] }

const ACTION: Record<string, [string, string]> = { create: ['Tạo mới', 'green'], update: ['Cập nhật', 'blue'], error: ['Lỗi, bỏ qua', 'red'] }

const KIND = {
  contact: { url: '/contacts/import', template: '/contacts/import-template.xlsx', file: 'mau-nhap-khach-hang.xlsx', title: 'Nhập khách hàng từ Excel',
    hint: 'Dùng tệp mẫu để đúng tên cột. Khách trùng số điện thoại (hoặc email) sẽ được cập nhật, không tạo trùng.', name: 'Họ tên', key: 'SĐT' },
  product: { url: '/products/import', template: '/products/import-template.xlsx', file: 'mau-nhap-san-pham.xlsx', title: 'Nhập sản phẩm từ Excel',
    hint: 'Dùng tệp mẫu để đúng tên cột. Sản phẩm trùng mã SKU sẽ được cập nhật; tồn đầu chỉ dùng cho sản phẩm mới.', name: 'Tên sản phẩm', key: 'Mã SKU' },
}

/** Nhập từ Excel theo 2 bước: kiểm tra (không ghi) → xem kết quả từng dòng → xác nhận ghi. */
export function ImportModal({ open, onClose, onDone, kind = 'contact' }: { open: boolean; onClose: () => void; onDone: () => void; kind?: 'contact' | 'product' }) {
  const k = KIND[kind]
  const [file, setFile] = useState<File>()
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)
  // Khách trong tệp đã đồng ý nhận quảng cáo (có bằng chứng chung); để trống = "Chưa rõ"
  const [channels, setChannels] = useState<string[]>([])
  const [evidence, setEvidence] = useState('')
  // Tạo lead cho từng khách trong tệp (M3), ví dụ danh sách khách hỏi ở hội chợ
  const { me } = useAuth()
  const [leadSource, setLeadSource] = useState<string>()
  const reset = () => { setFile(undefined); setResult(undefined); setChannels([]); setEvidence(''); setLeadSource(undefined) }
  const consentInvalid = channels.length > 0 && evidence.trim().length < 5
  const send = async (dryRun: boolean) => {
    if (!file) return
    const fd = new FormData(); fd.append('file', file)
    if (channels.length) { fd.append('consentChannels', channels.join(',')); fd.append('consentEvidence', evidence.trim()) }
    if (leadSource) fd.append('leadSource', leadSource)
    setBusy(true)
    try {
      const r = await api.post<Result>(`${k.url}?dryRun=${dryRun}`, fd)
      setResult(r.data)
      if (!dryRun) { message.success(`Đã nhập: ${r.data.created} tạo mới, ${r.data.updated} cập nhật`); onDone() }
    } catch (e) { message.error(errorText(e)) } finally { setBusy(false) }
  }
  const committed = result && !result.dryRun
  return (
    <Modal open={open} width={760} title={k.title} onCancel={() => { reset(); onClose() }} destroyOnHidden
      footer={<Space>
        <Button onClick={() => { reset(); onClose() }}>{committed ? 'Đóng' : 'Hủy'}</Button>
        {!result && <Button type="primary" disabled={!file || consentInvalid} loading={busy} onClick={() => send(true)}>Kiểm tra</Button>}
        {result?.dryRun && <Button type="primary" disabled={!result.created && !result.updated} loading={busy} onClick={() => send(false)}>
          Ghi {result.created + result.updated} dòng</Button>}
      </Space>}>
      {!result && <>
        <Alert type="info" showIcon style={{ marginBottom: 12 }} title={k.hint}
          action={<Button size="small" icon={<DownloadOutlined />} onClick={() => download(k.template, {}, k.file)}>Tệp mẫu</Button>} />
        <Upload.Dragger accept=".xlsx" maxCount={1} beforeUpload={(f) => { setFile(f); return false }} onRemove={() => setFile(undefined)}
          fileList={file ? [{ uid: '1', name: file.name, status: 'done' }] : []}>
          <p className="ant-upload-drag-icon"><InboxOutlined /></p>
          <p>Kéo thả hoặc bấm để chọn tệp .xlsx (tối đa 5.000 dòng)</p>
        </Upload.Dragger>
        {kind === 'contact' && <div style={{ marginTop: 16 }}>
          <div style={{ marginBottom: 6 }}>Khách trong tệp đã đồng ý nhận quảng cáo qua (bỏ trống nếu chưa rõ, khi đó không gửi quảng cáo được):</div>
          <Checkbox.Group value={channels} onChange={(v) => setChannels(v as string[])}
            options={Object.entries(CONSENT_CHANNEL).map(([value, label]) => ({ value, label }))} />
          {channels.length > 0 && <Input.TextArea style={{ marginTop: 8 }} rows={2} maxLength={500} value={evidence} onChange={(e) => setEvidence(e.target.value)}
            status={consentInvalid ? 'error' : undefined} placeholder="Bằng chứng khách đã đồng ý, ví dụ: phiếu đăng ký thành viên có ô đồng ý, lưu tại cửa hàng" />}
        </div>}
        {kind === 'contact' && can(me, 'lead:write') && <div style={{ marginTop: 16 }}>
          <div style={{ marginBottom: 6 }}>Tạo lead cho từng khách trong tệp (bỏ trống nếu chỉ nhập hồ sơ):</div>
          <Select allowClear placeholder="Nguồn lead" style={{ width: 220 }} value={leadSource} onChange={setLeadSource} options={LEAD_SOURCES} className="import-lead-source" />
        </div>}
      </>}
      {result && <>
        {committed && <Alert type="success" showIcon style={{ marginBottom: 12 }} title="Đã ghi xong. Các dòng lỗi không được ghi; sửa trong tệp rồi nhập lại." />}
        <Space size={40} style={{ marginBottom: 12 }}>
          <Statistic title="Tổng dòng" value={result.total} />
          <Statistic title="Tạo mới" value={result.created} styles={{ content: { color: 'var(--ant-color-success)' } }} />
          <Statistic title="Cập nhật" value={result.updated} />
          <Statistic title="Lỗi" value={result.errors} styles={{ content: { color: result.errors ? 'var(--ant-color-error)' : undefined } }} />
        </Space>
        <Table size="small" rowKey="row" dataSource={result.rows} pagination={{ pageSize: 10, showSizeChanger: false }}
          columns={[
            { title: 'Dòng', dataIndex: 'row', width: 70 },
            { title: k.name, dataIndex: 'fullName', ellipsis: true },
            { title: k.key, dataIndex: 'phone', width: 150 },
            { title: 'Kết quả', dataIndex: 'action', width: 120, filters: Object.entries(ACTION).map(([value, [text]]) => ({ value, text })), onFilter: (v, r) => r.action === v,
              render: (a: string) => <Tag color={ACTION[a]?.[1]}>{ACTION[a]?.[0]}</Tag> },
            { title: 'Lý do', dataIndex: 'message', ellipsis: true },
          ]} />
      </>}
    </Modal>
  )
}
