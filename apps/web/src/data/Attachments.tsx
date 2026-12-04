import { Button, Empty, Popconfirm, Spin, Upload } from 'antd'
import { message } from '../feedback'
import { DeleteOutlined, DownloadOutlined, PaperClipOutlined, UploadOutlined } from '@ant-design/icons'
import { api, download, errorText } from '../api'
import { dt } from '../format'
import { useLoad } from '../useLoad'

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.gif,.txt,.csv,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip'
const size = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`)

/** Tệp đính kèm của một bản ghi (khách, lead, cơ hội, đơn, công việc). Tối đa 10 MB mỗi tệp. */
export function Attachments({ entity, entityId, canWrite }: { entity: string; entityId: string; canWrite: boolean }) {
  const { data, loading, reload } = useLoad<any[]>('/attachments', { entity, entityId })
  return (
    <>
      {canWrite && (
        <Upload accept={ACCEPT} multiple showUploadList={false}
          customRequest={async ({ file, onSuccess, onError }) => {
            const fd = new FormData()
            fd.append('entity', entity); fd.append('entityId', entityId); fd.append('file', file as Blob)
            try { await api.post('/attachments', fd); onSuccess?.({}); message.success(`Đã tải lên ${(file as File).name}`); void reload() }
            catch (e: any) { onError?.(e); message.error(errorText(e)) }
          }}>
          <Button icon={<UploadOutlined />} style={{ marginBottom: 12 }}>Tải tệp lên</Button>
        </Upload>
      )}
      <Spin spinning={loading}>
        {!data?.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có tệp" /> : data.map((f: any) => (
          <div key={f.id} className="attachment-row" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--ant-color-border-secondary)' }}>
            <PaperClipOutlined />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.file_name}</div>
              <small style={{ color: 'var(--muted)' }}>{size(f.size_bytes)} · {f.uploaded_by_name ?? 'Hệ thống'} · {dt(f.created_at)}</small>
            </div>
            <Button size="small" icon={<DownloadOutlined />} onClick={() => download(`/attachments/${f.id}/download`, {}, f.file_name)}>Tải về</Button>
            {canWrite && <Popconfirm title={`Xóa tệp ${f.file_name}?`} okText="Xóa" cancelText="Hủy"
              onConfirm={() => api.delete(`/attachments/${f.id}`).then(() => { message.success('Đã xóa tệp'); void reload() }).catch((e) => message.error(errorText(e)))}>
              <Button size="small" danger icon={<DeleteOutlined />} aria-label="Xóa tệp" />
            </Popconfirm>}
          </div>
        ))}
      </Spin>
    </>
  )
}
