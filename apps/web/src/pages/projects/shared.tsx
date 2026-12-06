import { DatePicker, Form, Input, InputNumber, Select, Space, Tag } from 'antd'
import dayjs from 'dayjs'
import { numInputProps } from '../../format'
import { useLoad } from '../../useLoad'

/** Gói bất động sản BĐS 2: dự án, block, trạng thái căn cấu hình được. */
export type UnitPhase = 'open' | 'held' | 'deposited' | 'sold'
export type UnitStatus = { key: string; label: string; color: string; phases: UnitPhase[]; sellable: boolean; system?: boolean }
export type Block = { id: string; name: string; kind: 'block' | 'zone'; floors: number | null; position: number; note: string | null; units: number }
export type Project = {
  id: string; code: string; name: string; developer: string | null; location: string | null; property_type: string; legal_status: string | null; progress: string | null
  handover_date: string | null; broker_fee_pct: number | null; sales_policy: string | null; description: string | null; status: string; custom: Record<string, unknown>
  blocks?: Block[]; units?: number; byPhase?: Record<UnitPhase, number>; availableValueVnd?: number
}

export const PROPERTY_TYPES: Record<string, string> = { apartment: 'Căn hộ', land: 'Đất nền', townhouse: 'Nhà phố', shophouse: 'Shophouse', villa: 'Biệt thự', mixed: 'Hỗn hợp' }
export const PROJECT_STATUS: Record<string, [string, string]> = { upcoming: ['Sắp mở bán', 'gold'], selling: ['Đang bán', 'green'], closed: ['Đã đóng', 'default'] }
export const PHASE_LABEL: Record<UnitPhase, string> = { open: 'Còn trong giỏ', held: 'Đang giữ chỗ', deposited: 'Đã cọc', sold: 'Đã bán (xuất kho)' }

export function useUnitStatuses() {
  return useLoad<UnitStatus[]>('/re/unit-statuses')
}

/** Chữ trắng hay đen tuỳ độ sáng màu nền */
export const textOn = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  const l = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
  return l > 0.6 ? '#1f1f1f' : '#fff'
}

export function StatusTag({ s, suffix }: { s?: { key: string; label: string; color: string }; suffix?: string }) {
  if (!s) return null
  return <Tag className={`unit-status unit-status-${s.key}`} style={{ background: s.color, color: textOn(s.color), borderColor: s.color }}>{s.label}{suffix ? ` ${suffix}` : ''}</Tag>
}

/** Các ô của form dự án (thêm, sửa). */
export function ProjectFields() {
  return <>
    <Space.Compact block>
      <Form.Item name="code" label="Mã dự án" style={{ width: '30%' }} rules={[{ required: true, message: 'Nhập mã' }, { pattern: /^[A-Za-z0-9_-]+$/, message: 'Chữ không dấu, số, gạch ngang' }]}
        tooltip="Dùng làm tiền tố mã căn, ví dụ SG"><Input maxLength={20} placeholder="SG" /></Form.Item>
      <Form.Item name="name" label="Tên dự án" style={{ width: '70%' }} rules={[{ required: true, message: 'Nhập tên dự án' }]}><Input maxLength={200} /></Form.Item>
    </Space.Compact>
    <Form.Item name="developer" label="Chủ đầu tư"><Input maxLength={200} /></Form.Item>
    <Form.Item name="location" label="Vị trí"><Input maxLength={300} placeholder="Phường, quận, tỉnh" /></Form.Item>
    <Space.Compact block>
      <Form.Item name="propertyType" label="Loại hình" style={{ width: '34%' }}><Select options={Object.entries(PROPERTY_TYPES).map(([value, label]) => ({ value, label }))} /></Form.Item>
      <Form.Item name="status" label="Trạng thái" style={{ width: '33%' }}><Select options={Object.entries(PROJECT_STATUS).map(([value, [label]]) => ({ value, label }))} /></Form.Item>
      <Form.Item name="brokerFeePct" label="Phí môi giới (%)" style={{ width: '33%' }} tooltip="% phí sàn nhận từ chủ đầu tư">
        <InputNumber min={0} max={100} style={{ width: '100%' }} {...numInputProps(2)} />
      </Form.Item>
    </Space.Compact>
    <Space.Compact block>
      <Form.Item name="handoverDate" label="Bàn giao dự kiến" style={{ width: '40%' }}><DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} /></Form.Item>
      <Form.Item name="progress" label="Tiến độ" style={{ width: '60%' }}><Input maxLength={500} placeholder="Đang thi công phần thân" /></Form.Item>
    </Space.Compact>
    <Form.Item name="legalStatus" label="Pháp lý"><Input.TextArea rows={2} maxLength={500} placeholder="Giấy phép xây dựng, bảo lãnh ngân hàng, đủ điều kiện mở bán..." /></Form.Item>
    <Form.Item name="salesPolicy" label="Chính sách bán hàng"><Input.TextArea rows={3} maxLength={5000} /></Form.Item>
    <Form.Item name="description" label="Mô tả" extra="AI dùng mô tả này để tư vấn khách"><Input.TextArea rows={3} maxLength={5000} /></Form.Item>
  </>
}

export const projectToForm = (p: Project) => ({
  code: p.code, name: p.name, developer: p.developer ?? undefined, location: p.location ?? undefined, propertyType: p.property_type, status: p.status,
  brokerFeePct: p.broker_fee_pct ?? undefined, handoverDate: p.handover_date ? dayjs(p.handover_date) : undefined, progress: p.progress ?? undefined,
  legalStatus: p.legal_status ?? undefined, salesPolicy: p.sales_policy ?? undefined, description: p.description ?? undefined,
})
export const projectFromForm = (v: any) => ({
  ...v, handoverDate: v.handoverDate ? dayjs(v.handoverDate).format('YYYY-MM-DD') : null, brokerFeePct: v.brokerFeePct ?? null,
  developer: v.developer || null, location: v.location || null, progress: v.progress || null, legalStatus: v.legalStatus || null, salesPolicy: v.salesPolicy || null, description: v.description || null,
})

/** Ô chọn dự án, block, tầng của căn (form sửa sản phẩm). */
export function PlacementFields() {
  const projects = useLoad<Project[]>('/re/projects', { status: 'all' })
  const form = Form.useFormInstance()
  const projectId = Form.useWatch('projectId', form)
  const detail = useLoad<Project>(projectId ? `/re/projects/${projectId}` : null)
  if (!projects.data?.length) return null
  return <Space.Compact block>
    <Form.Item name="projectId" label="Dự án" style={{ width: '45%' }}>
      <Select allowClear showSearch optionFilterProp="label" options={projects.data.map((p) => ({ value: p.id, label: p.name }))}
        onChange={() => form.setFieldValue('blockId', null)} />
    </Form.Item>
    <Form.Item name="blockId" label="Block" style={{ width: '30%' }}>
      <Select allowClear disabled={!projectId} options={(detail.data?.blocks ?? []).map((b) => ({ value: b.id, label: b.name }))} />
    </Form.Item>
    <Form.Item name="floor" label="Tầng" style={{ width: '25%' }}><Input maxLength={10} /></Form.Item>
  </Space.Compact>
}
