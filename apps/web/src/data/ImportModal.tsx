import { useState } from 'react'
import { message } from '../feedback'
import { Alert, Button, Modal, Space, Statistic, Table, Tag, Upload } from 'antd'
import { DownloadOutlined, InboxOutlined } from '@ant-design/icons'
import { api, download, errorText } from '../api'

type Result = { total: number; created: number; updated: number; errors: number; dryRun: boolean; rows: { row: number; action: 'create' | 'update' | 'error'; fullName?: string; phone?: string | null; message?: string }[] }

const ACTION: Record<string, [string, string]> = { create: ['Tạo mới', 'green'], update: ['Cập nhật', 'blue'], error: ['Lỗi, bỏ qua', 'red'] }

/** Nhập khách từ Excel theo 2 bước: kiểm tra (không ghi) → xem kết quả từng dòng → xác nhận ghi. */
export function ImportModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File>()
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)
  const reset = () => { setFile(undefined); setResult(undefined) }
  const send = async (dryRun: boolean) => {
    if (!file) return
    const fd = new FormData(); fd.append('file', file)
    setBusy(true)
    try {
      const r = await api.post<Result>(`/contacts/import?dryRun=${dryRun}`, fd)
      setResult(r.data)
      if (!dryRun) { message.success(`Đã nhập: ${r.data.created} tạo mới, ${r.data.updated} cập nhật`); onDone() }
    } catch (e) { message.error(errorText(e)) } finally { setBusy(false) }
  }
  const committed = result && !result.dryRun
  return (
    <Modal open={open} width={760} title="Nhập khách hàng từ Excel" onCancel={() => { reset(); onClose() }} destroyOnHidden
      footer={<Space>
        <Button onClick={() => { reset(); onClose() }}>{committed ? 'Đóng' : 'Hủy'}</Button>
        {!result && <Button type="primary" disabled={!file} loading={busy} onClick={() => send(true)}>Kiểm tra</Button>}
        {result?.dryRun && <Button type="primary" disabled={!result.created && !result.updated} loading={busy} onClick={() => send(false)}>
          Ghi {result.created + result.updated} dòng</Button>}
      </Space>}>
      {!result && <>
        <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Dùng tệp mẫu để đúng tên cột. Khách trùng số điện thoại (hoặc email) sẽ được cập nhật, không tạo trùng."
          action={<Button size="small" icon={<DownloadOutlined />} onClick={() => download('/contacts/import-template.xlsx', {}, 'mau-nhap-khach-hang.xlsx')}>Tệp mẫu</Button>} />
        <Upload.Dragger accept=".xlsx" maxCount={1} beforeUpload={(f) => { setFile(f); return false }} onRemove={() => setFile(undefined)}
          fileList={file ? [{ uid: '1', name: file.name, status: 'done' }] : []}>
          <p className="ant-upload-drag-icon"><InboxOutlined /></p>
          <p>Kéo thả hoặc bấm để chọn tệp .xlsx (tối đa 5.000 dòng)</p>
        </Upload.Dragger>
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
            { title: 'Họ tên', dataIndex: 'fullName', ellipsis: true },
            { title: 'SĐT', dataIndex: 'phone', width: 130 },
            { title: 'Kết quả', dataIndex: 'action', width: 120, filters: Object.entries(ACTION).map(([value, [text]]) => ({ value, text })), onFilter: (v, r) => r.action === v,
              render: (a: string) => <Tag color={ACTION[a]?.[1]}>{ACTION[a]?.[0]}</Tag> },
            { title: 'Lý do', dataIndex: 'message', ellipsis: true },
          ]} />
      </>}
    </Modal>
  )
}
