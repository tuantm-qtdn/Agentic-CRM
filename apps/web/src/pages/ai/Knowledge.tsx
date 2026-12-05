import { useState } from 'react'
import { Alert, Button, Card, Drawer, Form, Input, Modal, Popconfirm, Select, Space, Switch, Tag, Typography, Upload } from 'antd'
import { DeleteOutlined, EditOutlined, PlusOutlined, SearchOutlined, UploadOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, num } from '../../format'
import { useLoad } from '../../useLoad'

type Doc = { id: string; title: string; content: string; kind: string; enabled: boolean; is_template: boolean; file_name: string | null; updated_at: string; chars: number }
type Chunk = { title: string; text: string; score: number; kind: string }

export const KNOWLEDGE_KIND: Record<string, [string, string]> = {
  faq: ['Hỏi đáp', 'blue'], policy: ['Chính sách', 'purple'], price: ['Bảng giá', 'gold'], product: ['Sản phẩm', 'green'], other: ['Khác', 'default'],
}
const kindOptions = Object.entries(KNOWLEDGE_KIND).map(([value, [label]]) => ({ value, label }))

/** M8 Kho kiến thức (US03): FAQ, chính sách, bảng giá để agent trả lời đúng thông tin của shop. */
export default function Knowledge() {
  const { me } = useAuth()
  const edit = can(me, 'agent:configure')
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<string>()
  const { data, loading, reload } = useLoad<Doc[]>('/knowledge', { q: q || undefined, kind })
  const [editing, setEditing] = useState<Doc | 'new' | null>(null)
  const [importing, setImporting] = useState(false)
  const [preview, setPreview] = useState(false)
  const toggle = (d: Doc, enabled: boolean) => call(api.patch(`/knowledge/${d.id}`, { enabled }), enabled ? 'Đã bật' : 'Đã tắt').then(reload)
  const remove = (d: Doc) => call(api.delete(`/knowledge/${d.id}`), 'Đã xóa').then(reload)
  return (
    <>
      <PageTitle title="Kho kiến thức" sub="Agent chỉ đọc những đoạn liên quan tới câu khách hỏi. Mục tắt thì agent không dùng."
        extra={<Space>
          <Button icon={<SearchOutlined />} onClick={() => setPreview(true)}>Thử tìm như agent</Button>
          {edit && <Button icon={<UploadOutlined />} onClick={() => setImporting(true)}>Tải tệp lên</Button>}
          {edit && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>Thêm mục</Button>}
        </Space>} />
      <Space wrap style={{ marginBottom: 12 }}>
        <Input.Search aria-label="Tìm kiến thức" allowClear placeholder="Tìm theo tiêu đề, nội dung" style={{ width: 280 }} onSearch={setQ} />
        <Select aria-label="Loại kiến thức" allowClear placeholder="Loại" style={{ width: 150 }} value={kind} onChange={setKind} options={kindOptions} />
      </Space>
      <GridTable gridKey="knowledge" rowKey="id" size="small" loading={loading} dataSource={data} pagination={{ pageSize: 50, showSizeChanger: false }}
        locale={{ emptyText: 'Chưa có kiến thức. Thêm FAQ, chính sách đổi trả, bảng giá để agent trả lời đúng.' }}
        columns={[
          { key: 'title', title: 'Tiêu đề', dataIndex: 'title', render: (v, d: Doc) => <>
            <a onClick={() => setEditing(d)}>{v}</a>
            {d.is_template && <Tag color="orange" style={{ marginLeft: 6 }}>Mẫu, cần sửa</Tag>}
            <div><Typography.Text type="secondary" ellipsis style={{ fontSize: 12, maxWidth: 520 }}>{d.content.slice(0, 160)}</Typography.Text></div>
          </> },
          { key: 'kind', title: 'Loại', dataIndex: 'kind', width: 120, render: (v) => <Tag color={KNOWLEDGE_KIND[v]?.[1]}>{KNOWLEDGE_KIND[v]?.[0] ?? v}</Tag> },
          { key: 'chars', title: 'Độ dài', dataIndex: 'chars', width: 100, align: 'right', render: (v) => `${num(v)} ký tự` },
          { key: 'file', title: 'Nguồn', dataIndex: 'file_name', width: 160, render: (v) => v ?? 'Soạn tay' },
          { key: 'updated_at', title: 'Cập nhật', dataIndex: 'updated_at', width: 150, render: dt },
          { key: 'enabled', title: 'Dùng', dataIndex: 'enabled', width: 80, render: (v, d: Doc) => <Switch size="small" aria-label={`Dùng ${d.title}`} checked={v} disabled={!edit} onChange={(c) => void toggle(d, c)} /> },
          ...(edit ? [{ key: 'act', width: 90, render: (_: unknown, d: Doc) => <Space>
            <Button size="small" type="text" icon={<EditOutlined />} aria-label="Sửa" onClick={() => setEditing(d)} />
            <Popconfirm title="Xóa mục kiến thức này?" description="Nội dung vẫn lưu trong nhật ký thao tác." okText="Xóa" okButtonProps={{ danger: true }} cancelText="Thôi" onConfirm={() => remove(d)}>
              <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="Xóa" />
            </Popconfirm>
          </Space> }] : []),
        ]} />
      <DocDrawer doc={editing} readOnly={!edit} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload() }} />
      <ImportModal open={importing} onClose={() => setImporting(false)} onDone={() => { setImporting(false); void reload() }} />
      <PreviewModal open={preview} onClose={() => setPreview(false)} />
    </>
  )
}

function DocDrawer({ doc, readOnly, onClose, onSaved }: { doc: Doc | 'new' | null; readOnly: boolean; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm()
  const isNew = doc === 'new'
  const save = async () => {
    const v = await form.validateFields()
    const r = await call(isNew ? api.post('/knowledge', v) : api.patch(`/knowledge/${(doc as Doc).id}`, v), 'Đã lưu')
    if (r) onSaved()
  }
  return (
    <Drawer open={!!doc} onClose={onClose} size="large" destroyOnHidden title={isNew ? 'Thêm mục kiến thức' : 'Mục kiến thức'}
      extra={!readOnly && <Button type="primary" onClick={() => void save()}>Lưu</Button>}>
      <Form form={form} layout="vertical" disabled={readOnly} initialValues={isNew ? { kind: 'faq', enabled: true } : doc ?? undefined}>
        <Form.Item name="title" label="Tiêu đề" rules={[{ required: true, message: 'Nhập tiêu đề' }]}><Input maxLength={200} placeholder="Ví dụ: Chính sách đổi trả" /></Form.Item>
        <Space size={24}>
          <Form.Item name="kind" label="Loại"><Select style={{ width: 160 }} options={kindOptions} /></Form.Item>
          <Form.Item name="enabled" label="Cho agent dùng" valuePropName="checked"><Switch /></Form.Item>
        </Space>
        <Form.Item name="content" label="Nội dung" rules={[{ required: true, message: 'Nhập nội dung' }]}
          extra="Viết rõ ràng, mỗi ý một đoạn. Với hỏi đáp, ghi 'Hỏi: ...' rồi 'Đáp: ...' để agent tìm đúng.">
          <Input.TextArea rows={18} maxLength={50000} showCount />
        </Form.Item>
      </Form>
    </Drawer>
  )
}

function ImportModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<{ name: string; text: string }>()
  const [kind, setKind] = useState('faq')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!file) return
    setBusy(true)
    const r = await call<{ created: number }>(api.post('/knowledge/import', { fileName: file.name, text: file.text, kind }))
    setBusy(false)
    if (r) { Modal.success({ title: `Đã thêm ${r.created} mục kiến thức` }); setFile(undefined); onDone() }
  }
  return (
    <Modal open={open} onCancel={onClose} title="Tải tệp vào kho kiến thức" okText="Tải lên" cancelText="Đóng" onOk={() => void submit()} okButtonProps={{ disabled: !file, loading: busy }} destroyOnHidden>
      <Alert type="info" showIcon style={{ marginBottom: 12 }}
        title="Nhận tệp .txt, .md, .csv. Tệp .md được tách thành nhiều mục theo tiêu đề (#, ##). Tệp .csv (bảng giá) mỗi dòng thành một ý. PDF hoặc Word: mở tệp, chép nội dung rồi dán vào ô Thêm mục." />
      <Space orientation="vertical" style={{ width: '100%' }}>
        <Upload accept=".txt,.md,.csv" maxCount={1} showUploadList={false}
          beforeUpload={(f) => { void f.text().then((text) => setFile({ name: f.name, text })); return false }}>
          <Button icon={<UploadOutlined />}>Chọn tệp</Button>
        </Upload>
        {file && <Typography.Text>{file.name} · {num(file.text.length)} ký tự</Typography.Text>}
        <Select aria-label="Loại kiến thức của tệp" value={kind} onChange={setKind} options={kindOptions} style={{ width: 200 }} />
      </Space>
    </Modal>
  )
}

function PreviewModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [res, setRes] = useState<Chunk[]>()
  const search = async (q: string) => { if (q.trim()) setRes(await call<Chunk[]>(api.post('/knowledge/search', { q }))) }
  return (
    <Modal open={open} onCancel={() => { setRes(undefined); onClose() }} footer={null} width={720} title="Thử tìm như agent" destroyOnHidden>
      <Typography.Paragraph type="secondary">Gõ câu khách hay hỏi để xem agent sẽ đọc những đoạn nào. Không thấy đoạn đúng thì sửa tiêu đề hoặc thêm từ khóa vào nội dung.</Typography.Paragraph>
      <Input.Search aria-label="Câu hỏi thử tìm" enterButton="Tìm" placeholder="Ví dụ: đổi trả trong bao lâu" onSearch={(v) => void search(v)} />
      <div style={{ marginTop: 12 }}>
        {res?.length === 0 && <Typography.Text type="secondary">Kho kiến thức trống hoặc đang tắt hết.</Typography.Text>}
        {res?.map((c, i) => <Card key={i} size="small" className="knowledge-hit" style={{ marginBottom: 8 }}
          title={<>{c.title} <Tag color={KNOWLEDGE_KIND[c.kind]?.[1]}>{KNOWLEDGE_KIND[c.kind]?.[0]}</Tag></>} extra={c.score > 0 ? <Tag color="green">Khớp {c.score}</Tag> : <Tag>Mặc định</Tag>}>
          <Typography.Paragraph ellipsis={{ rows: 4, expandable: true }} style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>{c.text}</Typography.Paragraph>
        </Card>)}
      </div>
    </Modal>
  )
}
