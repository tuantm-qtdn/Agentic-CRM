import { useEffect, useState, type ReactNode } from 'react'
import { message } from '../feedback'
import { Button, Drawer, Form, Space, type FormInstance } from 'antd'
import { errorText } from '../api'

/**
 * Mẫu form tạo/sửa trong Drawer. `onSubmit` gọi API; nếu server trả lỗi chuẩn `{ error, code, issues }`
 * thì lỗi từng trường (issues[].path) hiện ngay dưới ô nhập tương ứng.
 */
export function FormDrawer<V extends object = any>(props: {
  open: boolean; title: ReactNode; onClose: () => void; onSubmit: (values: V) => Promise<unknown>
  initialValues?: Partial<V>; children: ReactNode; width?: number; okText?: string; form?: FormInstance<V>
  /** Ánh xạ tên trường API → tên trường form khi khác nhau. */
  fieldMap?: Record<string, string>
}) {
  const [own] = Form.useForm<V>()
  const form = props.form ?? own
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (props.open) { form.resetFields(); if (props.initialValues) form.setFieldsValue(props.initialValues as any) } }, [props.open]) // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    let values: V
    try { values = await form.validateFields() } catch { return } // lỗi nhập đã hiện dưới từng ô
    setSaving(true)
    try {
      await props.onSubmit(values)
      props.onClose()
    } catch (e: any) {
      const issues: { path: string; message: string }[] = e?.response?.data?.issues ?? []
      const known = issues.filter((i) => i.path && form.getFieldInstance((props.fieldMap?.[i.path] ?? i.path) as any))
      if (known.length) form.setFields(known.map((i) => ({ name: (props.fieldMap?.[i.path] ?? i.path) as any, errors: [i.message] })))
      if (known.length !== issues.length || !issues.length) message.error(errorText(e))
    } finally { setSaving(false) }
  }

  return (
    <Drawer title={props.title} open={props.open} onClose={props.onClose} size={props.width ?? 480} destroyOnHidden
      extra={<Space><Button onClick={props.onClose}>Hủy</Button><Button type="primary" loading={saving} onClick={submit}>{props.okText ?? 'Lưu'}</Button></Space>}>
      <Form form={form} layout="vertical" onFinish={submit}>{props.children}</Form>
    </Drawer>
  )
}
