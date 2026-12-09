import { useEffect, useRef, useState } from 'react'
import { Col, DatePicker, Form, Input, Row, Select, type SelectProps } from 'antd'
import dayjs from 'dayjs'
import { api } from '../api'

export const SOURCE_LABEL: Record<string, string> = {
  manual: 'Nhân viên nhập', import: 'Nhập Excel', zalo: 'Zalo', messenger: 'Messenger', webchat: 'Chat web', phone: 'Gọi điện',
  email: 'Email', web_form: 'Form web', api: 'Hệ thống khác', referral: 'Giới thiệu', store: 'Tại cửa hàng',
}
export const SOURCE_OPTIONS = Object.entries(SOURCE_LABEL).map(([value, label]) => ({ value, label }))
export const GENDER_LABEL: Record<string, string> = { male: 'Nam', female: 'Nữ', other: 'Khác' }
export const GENDER_OPTIONS = Object.entries(GENDER_LABEL).map(([value, label]) => ({ value, label }))
export const CONSENT_CHANNEL: Record<string, string> = { sms: 'SMS', email: 'Email', zalo: 'Zalo', messenger: 'Messenger', call: 'Gọi điện' }
export const PURPOSE_LABEL: Record<string, string> = { transactional: 'Giao dịch', care: 'Chăm sóc', marketing: 'Quảng cáo' }
export const DUP_REASON: Record<string, string> = { phone: 'Trùng số điện thoại', email: 'Trùng email', name: 'Tên gần giống, cùng công ty' }

/** Ô chọn công ty tìm trên server theo tên hoặc mã số thuế. */
export function CompanySelect(props: Omit<SelectProps<string>, 'options' | 'onSearch' | 'showSearch' | 'filterOption'>) {
  const [opts, setOpts] = useState<{ value: string; label: string }[]>([])
  const [loading, setLoading] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const search = (q: string) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      setLoading(true)
      try {
        const r = await api.get('/companies', { params: { q: q || undefined, pageSize: 20 } })
        setOpts(r.data.items.map((c: any) => ({ value: c.id, label: c.tax_code ? `${c.name} · ${c.tax_code}` : c.name })))
      } finally { setLoading(false) }
    }, 250)
  }
  useEffect(() => { search(''); return () => clearTimeout(timer.current) }, [])
  useEffect(() => {
    const v = props.value
    if (!v || opts.some((o) => o.value === v)) return
    api.get(`/companies/${v}`).then((r) => setOpts((o) => [{ value: v, label: r.data.name }, ...o])).catch(() => undefined)
  }, [props.value]) // eslint-disable-line react-hooks/exhaustive-deps
  return <Select allowClear showSearch={{ filterOption: false, onSearch: search }} loading={loading} options={opts} placeholder="Gõ tên hoặc mã số thuế" {...props} />
}

/** Ô nhập thông tin mở rộng của khách (M2): ngày sinh, giới tính, địa chỉ, nguồn, công ty. */
export function ContactExtraFields() {
  return <>
    <Row gutter={12}>
      <Col span={12}><Form.Item name="birthday" label="Ngày sinh"><DatePicker format="DD/MM/YYYY" placeholder="Chọn ngày" style={{ width: '100%' }} disabledDate={(d) => d.isAfter(dayjs())} /></Form.Item></Col>
      <Col span={12}><Form.Item name="gender" label="Giới tính"><Select allowClear options={GENDER_OPTIONS} /></Form.Item></Col>
    </Row>
    <Form.Item name="address" label="Địa chỉ"><Input.TextArea rows={2} maxLength={300} /></Form.Item>
    <Row gutter={12}>
      <Col span={12}><Form.Item name="source" label="Nguồn"><Select allowClear options={SOURCE_OPTIONS} /></Form.Item></Col>
      <Col span={12}><Form.Item name="companyId" label="Công ty"><CompanySelect /></Form.Item></Col>
    </Row>
  </>
}

/** Giá trị form → body API (ngày sinh dạng YYYY-MM-DD; ô trống gửi null khi sửa, bỏ qua khi tạo). */
export function extraToApi(v: any, forUpdate: boolean) {
  const empty = forUpdate ? null : undefined
  return {
    birthday: v.birthday ? dayjs(v.birthday).format('YYYY-MM-DD') : empty,
    gender: v.gender || empty, address: v.address || empty, source: v.source || empty, companyId: v.companyId || empty,
  }
}

export const extraToForm = (c: any) => ({
  birthday: c.birthday ? dayjs(c.birthday) : undefined, gender: c.gender ?? undefined, address: c.address ?? undefined,
  source: c.source ?? undefined, companyId: c.company_id ?? undefined,
})
