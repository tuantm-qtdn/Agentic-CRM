import { useState } from 'react'
import { Alert, Button, Input, InputNumber, Modal, Select, Space, Statistic, Table, Tag, Upload } from 'antd'
import { DownloadOutlined, InboxOutlined } from '@ant-design/icons'
import { api, download, errorText } from '../../api'
import { message } from '../../feedback'
import { vnd } from '../../format'

type Result = {
  dryRun: boolean; headerRow: number; total: number; created: number; updated: number; errors: number
  columns: { index: number; header: string; target: string | null }[]; targets: { key: string; label: string }[]
  newBlocks: string[]; priceChanges: number; priceKept: number; version: { id: string; name: string } | null
  rows: { row: number; action: 'create' | 'update' | 'error'; sku?: string; message?: string; price?: { from: number | null; to: number; kept?: string }; changes?: string[]; note?: string }[]
}
const ACTION: Record<string, [string, string]> = { create: ['Căn mới', 'green'], update: ['Cập nhật', 'blue'], error: ['Lỗi, bỏ qua', 'red'] }

/**
 * Nhập bảng hàng từ Excel của chủ đầu tư: tải tệp → khớp cột (tự khớp theo tên, sửa được) → xem trước từng dòng → ghi.
 * Giá đổi thì tạo phiên bản giá; căn đã cọc giữ giá lúc cọc.
 */
export function BoardImport({ projectId, open, onClose, onDone }: { projectId: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File>()
  const [result, setResult] = useState<Result>()
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [headerRow, setHeaderRow] = useState<number>()
  const [versionName, setVersionName] = useState('')
  const [busy, setBusy] = useState(false)
  const reset = () => { setFile(undefined); setResult(undefined); setMapping({}); setHeaderRow(undefined); setVersionName('') }
  const send = async (dryRun: boolean, over?: { mapping?: Record<string, string>; headerRow?: number }) => {
    if (!file) return
    const fd = new FormData()
    fd.append('file', file)
    const m = over?.mapping ?? mapping
    if (Object.keys(m).length) fd.append('mapping', JSON.stringify(m))
    const hr = over?.headerRow ?? headerRow
    if (hr) fd.append('headerRow', String(hr))
    if (versionName.trim()) fd.append('priceVersionName', versionName.trim())
    setBusy(true)
    try {
      const r = (await api.post<Result>(`/re/projects/${projectId}/import?dryRun=${dryRun}`, fd)).data
      setResult(r)
      if (!dryRun) {
        message.success(`Đã nhập: ${r.created} căn mới, ${r.updated} cập nhật${r.version ? `, tạo phiên bản giá "${r.version.name}"` : ''}`)
        onDone()
      }
    } catch (e) { message.error(errorText(e)) } finally { setBusy(false) }
  }
  const remap = (index: number, target: string) => {
    const cols = result?.columns ?? []
    // Giữ khớp hiện tại của mọi cột, đổi cột này; cột hệ thống khác đang trỏ cùng đích thì bỏ
    const next: Record<string, string> = Object.fromEntries(cols.map((c) => [String(c.index), c.target ?? '']))
    if (target) for (const k of Object.keys(next)) if (next[k] === target) next[k] = ''
    next[String(index)] = target
    setMapping(next)
    void send(true, { mapping: next })
  }
  const committed = result && !result.dryRun
  const close = () => { reset(); onClose() }
  return (
    <Modal open={open} width={980} title="Nhập bảng hàng từ Excel" onCancel={close} destroyOnHidden className="board-import"
      footer={<Space>
        <Button onClick={close}>{committed ? 'Đóng' : 'Hủy'}</Button>
        {!result && <Button type="primary" disabled={!file} loading={busy} onClick={() => send(true)}>Kiểm tra</Button>}
        {result?.dryRun && <Button type="primary" disabled={!result.created && !result.updated} loading={busy} onClick={() => send(false)} className="board-import-commit">
          Ghi {result.created + result.updated} căn</Button>}
      </Space>}>
      {!result && <>
        <Alert type="info" showIcon style={{ marginBottom: 12 }}
          title="Dùng thẳng bảng hàng của chủ đầu tư: hệ thống tự tìm dòng tiêu đề và khớp cột theo tên (Mã căn, Block, Tầng, Loại căn, Diện tích, Hướng, Tổng giá...). Anh/chị sửa khớp cột ở bước sau."
          action={<Button size="small" icon={<DownloadOutlined />} onClick={() => download('/re/import-template.xlsx', {}, 'mau-bang-hang.xlsx')}>Tệp mẫu</Button>} />
        <Upload.Dragger accept=".xlsx" maxCount={1} beforeUpload={(f) => { setFile(f); return false }} onRemove={() => setFile(undefined)}
          fileList={file ? [{ uid: '1', name: file.name, status: 'done' }] : []}>
          <p className="ant-upload-drag-icon"><InboxOutlined /></p>
          <p>Kéo tệp .xlsx vào đây hoặc bấm để chọn</p>
        </Upload.Dragger>
        <Input style={{ marginTop: 12 }} placeholder='Tên đợt giá nếu giá thay đổi, ví dụ "Mở bán đợt 2" (bỏ trống: "Nhập bảng hàng ngày...")' value={versionName} onChange={(e) => setVersionName(e.target.value)} maxLength={100} />
      </>}
      {result && <>
        <Space size={32} style={{ marginBottom: 12 }}>
          <Statistic title="Dòng" value={result.total} />
          <Statistic title="Căn mới" value={result.created} />
          <Statistic title="Cập nhật" value={result.updated} />
          <Statistic title="Lỗi" value={result.errors} />
          <Statistic title="Đổi giá" value={result.priceChanges} />
          <Statistic title="Giữ giá lúc cọc" value={result.priceKept} />
        </Space>
        {result.newBlocks.length > 0 && <Alert type="info" showIcon style={{ marginBottom: 8 }} title={`${result.dryRun ? 'Sẽ tạo' : 'Đã tạo'} block mới: ${result.newBlocks.join(', ')}`} />}
        {result.version && <Alert type="success" showIcon style={{ marginBottom: 8 }} title={`Đã tạo phiên bản giá "${result.version.name}"`} />}
        {result.dryRun && <>
          <Space style={{ marginBottom: 8 }} wrap>
            <span>Dòng tiêu đề:</span>
            <InputNumber min={1} max={50} value={result.headerRow} onChange={(v) => { if (v) { setHeaderRow(v); setMapping({}); void send(true, { headerRow: v, mapping: {} }) } }} style={{ width: 80 }} />
            <span style={{ color: 'var(--muted)' }}>Khớp cột (đổi thì kiểm tra lại ngay):</span>
          </Space>
          <Table size="small" rowKey="index" pagination={false} dataSource={result.columns} scroll={{ y: 220 }} className="board-import-mapping" style={{ marginBottom: 12 }}
            columns={[
              { title: 'Cột trong tệp', dataIndex: 'header' },
              { title: 'Ghi vào', width: 320, render: (_, c) => <Select style={{ width: '100%' }} value={c.target ?? ''} disabled={busy} data-col={c.header}
                options={[{ value: '', label: '— Bỏ qua —' }, ...result.targets.map((t) => ({ value: t.key, label: t.label }))]} onChange={(v) => remap(c.index, v)} /> },
            ]} />
        </>}
        <Table size="small" rowKey="row" pagination={{ pageSize: 50, showSizeChanger: false }} dataSource={result.rows} className="board-import-rows"
          columns={[
            { title: 'Dòng', dataIndex: 'row', width: 64 },
            { title: 'Mã căn', dataIndex: 'sku', width: 130 },
            { title: 'Kết quả', dataIndex: 'action', width: 120, render: (a) => <Tag color={ACTION[a]?.[1]}>{ACTION[a]?.[0]}</Tag> },
            { title: 'Giá', width: 260, render: (_, r) => r.price ? (r.price.from === null ? vnd(r.price.to) : <>{vnd(r.price.from)} → {vnd(r.price.to)}{r.price.kept && <Tag style={{ marginLeft: 4 }}>{r.price.kept}</Tag>}</>) : '—' },
            { title: 'Thay đổi khác', width: 240, render: (_, r) => r.changes?.length ? r.changes.map((c) => <div key={c} className="import-change">{c}</div>) : '' },
            { title: 'Ghi chú', render: (_, r) => <>{r.message && <span style={{ color: '#cf1322' }}>{r.message}</span>}{r.note && <span style={{ color: '#ad6800' }} className="import-note">{r.note}</span>}</> },
          ]} />
      </>}
    </Modal>
  )
}
