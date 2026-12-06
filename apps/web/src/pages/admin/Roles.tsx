import { useEffect, useState } from 'react'
import { Button, Card, Checkbox, Col, Empty, Form, Input, List, Modal, Popconfirm, Radio, Row, Space, Tag, Typography } from 'antd'
import { PlusOutlined, UndoOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { PageTitle } from '../../components/common'
import { PERMISSION_GROUPS, SCOPE_LABEL } from '../../permissions'
import { useLoad } from '../../useLoad'

type Role = { key: string; name: string; description: string | null; permissions: string[]; dataScope: string; isSystem: boolean; customized: boolean; userCount: number }

/** Vai trò & quyền: ma trận quyền theo phân hệ và phạm vi dữ liệu cho từng vai trò. */
export default function Roles() {
  const roles = useLoad<Role[]>('/admin/roles')
  const [sel, setSel] = useState<string>()
  const [draft, setDraft] = useState<Role>()
  const [creating, setCreating] = useState(false)
  const [form] = Form.useForm()
  const cur = roles.data?.find((r) => r.key === (sel ?? roles.data?.[0]?.key))
  useEffect(() => { if (cur) setDraft({ ...cur }) }, [cur?.key, roles.data])
  const dirty = !!draft && !!cur && (draft.dataScope !== cur.dataScope || draft.name !== cur.name || [...draft.permissions].sort().join() !== [...cur.permissions].sort().join())

  const save = async (r: Role) => {
    const ok = await call(api.put(`/admin/roles/${r.key}`, { name: r.name, description: r.description, permissions: r.permissions, dataScope: r.dataScope }), 'Đã lưu vai trò')
    if (ok) { setSel(r.key); await roles.reload() }
    return ok
  }
  const toggle = (p: string, on: boolean) => draft && setDraft({ ...draft, permissions: on ? [...draft.permissions, p] : draft.permissions.filter((x) => x !== p) })
  const create = async () => {
    const v = await form.validateFields()
    if (await save({ key: v.key, name: v.name, description: null, permissions: ['contact:read'], dataScope: 'own', isSystem: false, customized: true, userCount: 0 })) { setCreating(false); form.resetFields() }
  }

  return (
    <>
      <PageTitle title="Vai trò & quyền" sub="Quyền áp dụng cho mọi người có vai trò đó, hiệu lực trong vòng 30 giây"
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Thêm vai trò</Button>} />
      <Row gutter={16}>
        <Col xs={24} md={8} xl={6}>
          <Card size="small" styles={{ body: { padding: 0 } }}>
            <List dataSource={roles.data} loading={roles.loading && !roles.data} renderItem={(r) => (
              <List.Item onClick={() => setSel(r.key)} style={{ cursor: 'pointer', padding: '10px 14px', background: r.key === cur?.key ? 'var(--p50)' : undefined }}>
                <List.Item.Meta title={<Space size={6}>{r.name}{!r.isSystem && <Tag color="purple">Tùy chỉnh</Tag>}{r.isSystem && r.customized && <Tag>Đã sửa</Tag>}</Space>}
                  description={<small>{r.userCount} người · {SCOPE_LABEL[r.dataScope]}</small>} />
              </List.Item>
            )} />
          </Card>
        </Col>
        <Col xs={24} md={16} xl={18}>
          {!draft ? <Empty /> : (
            <Card size="small" title={<Space><b>{draft.name}</b><Typography.Text type="secondary" style={{ fontSize: 12 }}>{draft.key}</Typography.Text></Space>}
              extra={<Space>
                {draft.isSystem && draft.customized && <Popconfirm title="Đưa vai trò về quyền mặc định?" okText="Đồng ý" cancelText="Hủy"
                  onConfirm={() => call(api.delete(`/admin/roles/${draft.key}`), 'Đã đưa về mặc định').then(() => roles.reload())}><Button size="small" icon={<UndoOutlined />}>Về mặc định</Button></Popconfirm>}
                {!draft.isSystem && <Popconfirm title="Xóa vai trò này?" okText="Xóa" okButtonProps={{ danger: true }} cancelText="Hủy"
                  onConfirm={() => call(api.delete(`/admin/roles/${draft.key}`), 'Đã xóa').then(() => { setSel(undefined); return roles.reload() })}><Button size="small" danger>Xóa</Button></Popconfirm>}
                <Button size="small" onClick={() => cur && setDraft({ ...cur })} disabled={!dirty}>Hủy thay đổi</Button>
                <Button size="small" type="primary" disabled={!dirty} onClick={() => save(draft)}>Lưu</Button>
              </Space>}>
              <Form layout="vertical">
                {!draft.isSystem && <Form.Item label="Tên vai trò"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} style={{ maxWidth: 360 }} /></Form.Item>}
                <Form.Item label="Phạm vi dữ liệu" extra={<>Áp cho khách hàng và mọi thứ gắn với khách: lead, cơ hội, đơn hàng, báo giá, lịch hẹn, hội thoại; công việc theo người được giao. "Khách mình phụ trách" gồm cả khách mình đang được giao hội thoại hoặc lead.<br />Mặc định: Nhân viên bán hàng chỉ thấy khách mình phụ trách; Chủ cửa hàng, Quản lý, Chăm sóc khách hàng, Kế toán thấy toàn cửa hàng.</>}>
                  <Radio.Group value={draft.dataScope} onChange={(e) => setDraft({ ...draft, dataScope: e.target.value })}
                    options={Object.entries(SCOPE_LABEL).map(([value, label]) => ({ value, label }))} />
                </Form.Item>
              </Form>
              <Row gutter={[16, 12]}>
                {PERMISSION_GROUPS.map((g) => (
                  <Col key={g.group} xs={24} lg={12} xl={8}>
                    <div style={{ border: '1px solid var(--line2)', borderRadius: 8, padding: '10px 12px', height: '100%' }}>
                      <b style={{ display: 'block', marginBottom: 6 }}>{g.group}</b>
                      {g.items.map(([p, label]) => (
                        <div key={p}><Checkbox checked={draft.permissions.includes(p)} disabled={draft.key === 'owner' && p === 'user:manage'} onChange={(e) => toggle(p, e.target.checked)}>{label}</Checkbox></div>
                      ))}
                    </div>
                  </Col>
                ))}
              </Row>
            </Card>
          )}
        </Col>
      </Row>
      <Modal title="Thêm vai trò" open={creating} onOk={create} okText="Tạo" onCancel={() => setCreating(false)} cancelText="Hủy" destroyOnHidden>
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="Tên vai trò" rules={[{ required: true, message: 'Nhập tên' }]}><Input placeholder="vd Nhân viên kho" /></Form.Item>
          <Form.Item name="key" label="Mã vai trò" rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{1,39}$/, message: 'Chữ thường không dấu, số, gạch dưới; bắt đầu bằng chữ' }]}><Input placeholder="vd nhan_vien_kho" /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}
