import { useState } from 'react'
import { Form, Input, Modal } from 'antd'
import { api, call } from '../api'
import { useAuth } from '../auth'

/** Tên hiện tại chỉ là email hoặc bỏ trống: coi như chưa có tên */
export const lacksName = (name?: string | null, email?: string | null) => !name?.trim() || name.includes('@') || name === email

/** K7: tài khoản mới chưa có tên thì hỏi tên ở lần đăng nhập đầu (tên hiện trên việc, đơn, tin nhắn). */
export function NamePrompt() {
  const { me, reload } = useAuth()
  const [later, setLater] = useState(() => sessionStorage.getItem('crm_name_later') === '1')
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  if (!me || me.kind !== 'user' || later || !lacksName(me.full_name, me.email)) return null
  const save = async () => {
    const v = await form.validateFields()
    setBusy(true)
    const r = await call(api.put('/auth/me/name', { fullName: v.fullName }), 'Đã lưu tên của bạn')
    setBusy(false)
    if (r) reload()
  }
  return (
    <Modal open title="Tên của bạn là gì?" okText="Lưu" cancelText="Để sau" confirmLoading={busy} onOk={save} className="name-prompt"
      onCancel={() => { sessionStorage.setItem('crm_name_later', '1'); setLater(true) }}>
      <p>Tên hiện trên công việc, đơn hàng và tin nhắn để đồng nghiệp biết ai đang phụ trách.</p>
      <Form form={form} layout="vertical">
        <Form.Item name="fullName" label="Họ và tên" rules={[{ required: true, min: 2, message: 'Nhập tên từ 2 ký tự' }]}><Input maxLength={120} autoFocus /></Form.Item>
      </Form>
    </Modal>
  )
}
