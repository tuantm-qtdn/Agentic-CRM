import { Checkbox, DatePicker, Form, Input, InputNumber, Select, Tag } from 'antd'
import dayjs from 'dayjs'
import type { ListColumn } from '../templates'
import { useLoad } from '../useLoad'

export type CustomFieldDef = { id: string; entity: string; key: string; label: string; type: 'text' | 'number' | 'date' | 'select' | 'multiselect' | 'boolean'; options: string[]; required: boolean; position: number; sensitive?: boolean }

export const FIELD_TYPE_LABEL: Record<CustomFieldDef['type'], string> = {
  text: 'Chữ', number: 'Số', date: 'Ngày', select: 'Chọn một', multiselect: 'Chọn nhiều', boolean: 'Có/Không',
}

/** Định nghĩa trường tùy biến của một đối tượng (khách, lead, đơn...). */
export function useCustomFields(entity: string) {
  return useLoad<CustomFieldDef[]>('/custom-fields', { entity }).data ?? []
}

/** Hiển thị giá trị theo kiểu trường. */
export function customValue(def: CustomFieldDef, v: unknown) {
  if (v === undefined || v === null || v === '') return '—'
  switch (def.type) {
    case 'boolean': return v ? 'Có' : 'Không'
    case 'date': return dayjs(String(v)).format('DD/MM/YYYY')
    case 'number': return Number(v).toLocaleString('vi-VN')
    case 'multiselect': return (v as string[]).map((x) => <Tag key={x}>{x}</Tag>)
    default: return String(v)
  }
}

/** Cột bảng cho trường tùy biến (key `custom.<mã>`; ẩn/hiện được trong GridTable). */
export function customColumns<T extends { custom?: Record<string, unknown> }>(defs: CustomFieldDef[]): ListColumn<T>[] {
  return defs.map((d) => ({ key: `custom.${d.key}`, title: d.label, width: 140, render: (_: unknown, r: T) => customValue(d, r.custom?.[d.key]) }))
}

/** Ô nhập cho trường tùy biến, đặt trong Form (giá trị nằm ở `custom.<mã>`). Ngày dùng dayjs trong form, đổi sang yyyy-mm-dd khi gửi. */
export function CustomFieldInputs({ defs }: { defs: CustomFieldDef[] }) {
  return <>
    {defs.map((d) => (
      <Form.Item key={d.key} name={['custom', d.key]} label={d.label} valuePropName={d.type === 'boolean' ? 'checked' : 'value'}
        rules={d.required ? [{ required: true, message: `Nhập ${d.label.toLowerCase()}` }] : undefined}>
        {d.type === 'text' ? <Input />
          : d.type === 'number' ? <InputNumber style={{ width: '100%' }} />
          : d.type === 'date' ? <DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} />
          : d.type === 'boolean' ? <Checkbox>Có</Checkbox>
          : <Select allowClear mode={d.type === 'multiselect' ? 'multiple' : undefined} options={d.options.map((o) => ({ value: o, label: o }))} />}
      </Form.Item>
    ))}
  </>
}

/** Giá trị từ DB → giá trị form (ngày thành dayjs). */
export function customToForm(defs: CustomFieldDef[], custom: Record<string, unknown> = {}) {
  const out: Record<string, unknown> = {}
  for (const d of defs) { const v = custom[d.key]; out[d.key] = d.type === 'date' && v ? dayjs(String(v)) : v }
  return out
}

/** Giá trị form → body API (ngày thành yyyy-mm-dd, ô bỏ trống gửi null để xóa). */
export function customFromForm(defs: CustomFieldDef[], values: Record<string, unknown> = {}) {
  const out: Record<string, unknown> = {}
  for (const d of defs) {
    const v = values[d.key]
    out[d.key] = v === undefined || v === '' ? null : d.type === 'date' && v ? dayjs(v as any).format('YYYY-MM-DD') : v
  }
  return out
}
