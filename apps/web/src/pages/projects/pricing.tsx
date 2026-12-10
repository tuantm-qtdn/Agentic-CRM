import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Checkbox, DatePicker, Descriptions, Divider, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Spin, Switch, Table, Tag, Tooltip, Typography } from 'antd'
import { DeleteOutlined, FilePdfOutlined, MinusCircleOutlined, PlusOutlined, SendOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { api, call, errorText } from '../../api'
import { d, num, numInputProps, vnd } from '../../format'
import { message } from '../../feedback'
import { ContactSelect } from '../../templates'
import { useLoad } from '../../useLoad'
import type { Project } from './shared'

/** Gói bất động sản BĐS 3: chính sách thanh toán, chiết khấu, phiếu tính giá có duyệt hai cấp. */

export type Due = { type: 'days'; days: number } | { type: 'milestone'; milestone: string } | { type: 'date'; date: string }
export type Installment = { label: string; percent: number | null; amountVnd: number | null; due: Due; loan: boolean }
export type LoanTerms = { bank: string | null; maxPct: number; ratePct: number; months: number; graceMonths: number }
export type Plan = { id: string; name: string; kind: 'standard' | 'fast' | 'loan' | 'other'; installments: Installment[]; loan: LoanTerms | null; note: string | null; active: boolean; position: number }
export type Conditions = { planIds?: string[]; minUnits?: number; returningCustomer?: boolean; validFrom?: string; validTo?: string; blockIds?: string[] }
export type Discount = { id: string; name: string; kind: 'percent' | 'amount'; value: number; stackable: boolean; conditions: Conditions; needs_approval: boolean; active: boolean; blocker?: string | null }
export type ScheduleRow = { no: number; label: string; percent: number | null; amountVnd: number; customerVnd: number; bankVnd: number; dueDate: string | null; dueText: string; note?: string; kind: string }
export type Calc = {
  priceVnd: number; maintenanceVnd: number; baseVnd: number; discounts: { id: string; name: string; kind: string; value: number; amountVnd: number }[]
  extraDiscountVnd: number; discountVnd: number; netVnd: number; discountPct: number; extraPct: number; totalPayableVnd: number; schedule: ScheduleRow[]
  loan: { bank: string | null; loanVnd: number; loanPct: number; ratePct: number; months: number; graceMonths: number; firstPaymentVnd: number; lastPaymentVnd: number; totalInterestVnd: number } | null
}
export type SheetStatus = 'ready' | 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired'
export type Sheet = {
  id: string; code: string; project_id: string; product_id: string; contact_id: string | null; status: SheetStatus; approval_level: 'manager' | 'owner' | null; approval_reason: string | null
  extra_reason: string | null; net_vnd: number; price_vnd: number; discount_vnd: number; discount_pct: number; valid_until: string | null; sent_at: string | null; created_at: string
  decided_at: string | null; decision_note: string | null; sku?: string; project_name?: string; contact_name?: string | null; created_by?: string | null; created_by_name?: string | null; decided_by_name?: string | null
  snapshot: { calc: Calc; plan: { name: string } | null; depositDate: string; unit: { sku: string; block: string | null; floor: string | null; type: string | null; areaNet: number | null } }
}

export const PLAN_KIND: Record<Plan['kind'], string> = { standard: 'Chuẩn theo tiến độ', fast: 'Thanh toán nhanh', loan: 'Vay ngân hàng', other: 'Khác' }
export const SHEET_STATUS: Record<SheetStatus, [string, string]> = {
  ready: ['Dùng được', 'green'], pending: ['Chờ duyệt', 'gold'], approved: ['Đã duyệt', 'blue'], rejected: ['Bị từ chối', 'red'], cancelled: ['Đã huỷ', 'default'], expired: ['Hết hạn', 'orange'],
}
const LEVEL: Record<string, string> = { manager: 'Quản lý duyệt', owner: 'Chủ duyệt' }

const dueText = (x: Due) => (x.type === 'days' ? (x.days === 0 ? 'Khi đặt cọc' : `${x.days} ngày sau cọc`) : x.type === 'date' ? d(x.date) : `Khi ${x.milestone.toLowerCase()}`)
const discountText = (x: Pick<Discount, 'kind' | 'value'>) => (x.kind === 'percent' ? `${num(x.value, 2)}%` : vnd(x.value))
function conditionText(c: Conditions, plans: Plan[], blocks: { id: string; name: string }[]) {
  const out: string[] = []
  if (c.planIds?.length) out.push(`Phương án: ${c.planIds.map((id) => plans.find((p) => p.id === id)?.name ?? '?').join(', ')}`)
  if (c.blockIds?.length) out.push(`Block: ${c.blockIds.map((id) => blocks.find((b) => b.id === id)?.name ?? '?').join(', ')}`)
  if (c.minUnits) out.push(`Mua từ ${c.minUnits} căn`)
  if (c.returningCustomer) out.push('Khách đã từng mua')
  if (c.validFrom || c.validTo) out.push(`Hiệu lực ${c.validFrom ? d(c.validFrom) : '…'} – ${c.validTo ? d(c.validTo) : '…'}`)
  return out.join(' · ') || 'Mọi căn'
}

/** Mở PDF phiếu ở tab mới (giữ đăng nhập qua api); lỗi (chờ duyệt, hết hạn) báo bằng thông báo */
export async function openSheetPdf(id: string) {
  const w = window.open('', '_blank')
  try {
    const r = await api.get(`/re/price-sheets/${id}/pdf`, { responseType: 'blob' })
    const url = URL.createObjectURL(r.data)
    if (w) w.location.href = url; else window.open(url, '_blank')
  } catch (e: any) {
    w?.close()
    let msg = 'Không tải được PDF'
    try { const j = JSON.parse(await e.response.data.text()); msg = j.error ?? j.detail ?? msg } catch { msg = errorText(e) }
    message.error(msg)
  }
}

// ---------- Chính sách bán hàng của dự án (tab trong chi tiết dự án) ----------

export function PricingPolicy({ project, manage }: { project: Project; manage: boolean }) {
  const plans = useLoad<Plan[]>(`/re/projects/${project.id}/payment-plans`)
  const discounts = useLoad<Discount[]>(`/re/projects/${project.id}/discounts`)
  const [plan, setPlan] = useState<Partial<Plan> | null>(null)
  const [disc, setDisc] = useState<Partial<Discount> | null>(null)
  const blocks = project.blocks ?? []
  return <div className="pricing-policy">
    <Space style={{ marginBottom: 8, justifyContent: 'space-between', width: '100%' }}>
      <Typography.Title level={5} style={{ margin: 0 }}>Phương án thanh toán</Typography.Title>
      {manage && <Button icon={<PlusOutlined />} onClick={() => setPlan({ kind: 'standard', active: true, installments: [] })} className="add-plan">Thêm phương án</Button>}
    </Space>
    <Table<Plan> size="small" rowKey="id" loading={plans.loading} dataSource={plans.data ?? []} pagination={false} className="plans-table"
      locale={{ emptyText: 'Chưa có phương án. Thêm phương án chuẩn, thanh toán nhanh, vay ngân hàng để sale lập phiếu tính giá.' }}
      expandable={{ expandedRowRender: (p) => <PlanSchedule plan={p} /> }}
      columns={[
        { title: 'Tên', dataIndex: 'name', render: (v, p) => <>{v}{!p.active && <Tag style={{ marginLeft: 6 }}>Đã tắt</Tag>}</> },
        { title: 'Loại', dataIndex: 'kind', width: 160, render: (v) => PLAN_KIND[v as Plan['kind']] },
        { title: 'Số đợt', width: 80, align: 'right', render: (_, p) => p.installments.length },
        { title: 'Vay', width: 200, render: (_, p) => p.loan ? `Tối đa ${num(p.loan.maxPct)}%, ${num(p.loan.ratePct, 2)}%/năm, ${p.loan.months} tháng${p.loan.graceMonths ? `, ân hạn ${p.loan.graceMonths} tháng` : ''}` : '—' },
        ...(manage ? [{ width: 140, render: (_: unknown, p: Plan) => <Space>
          <Button size="small" onClick={() => setPlan(p)}>Sửa</Button>
          <Popconfirm title={`Xoá phương án ${p.name}?`} description="Phương án đã dùng trong phiếu thì chỉ tắt" okText="Xoá" cancelText="Không"
            onConfirm={async () => { const r = await call(api.delete(`/re/projects/${project.id}/payment-plans/${p.id}`)); if (r) { message.success(r.deactivated ? 'Phương án đã dùng nên chỉ tắt' : 'Đã xoá'); void plans.reload() } }}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space> }] : []),
      ]} />
    <Divider />
    <Space style={{ marginBottom: 8, justifyContent: 'space-between', width: '100%' }}>
      <Typography.Title level={5} style={{ margin: 0 }}>Chiết khấu</Typography.Title>
      {manage && <Button icon={<PlusOutlined />} onClick={() => setDisc({ kind: 'percent', stackable: true, active: true, needs_approval: false, conditions: {} })} className="add-discount">Thêm chiết khấu</Button>}
    </Space>
    <Table<Discount> size="small" rowKey="id" loading={discounts.loading} dataSource={discounts.data ?? []} pagination={false} className="discounts-table"
      locale={{ emptyText: 'Chưa có chiết khấu' }}
      columns={[
        { title: 'Tên', dataIndex: 'name', render: (v, x) => <>{v}{!x.active && <Tag style={{ marginLeft: 6 }}>Đã tắt</Tag>}{x.needs_approval && <Tag color="gold" style={{ marginLeft: 6 }}>Cần duyệt</Tag>}{!x.stackable && <Tag style={{ marginLeft: 6 }}>Không cộng dồn</Tag>}</> },
        { title: 'Mức', width: 140, align: 'right', render: (_, x) => discountText(x) },
        { title: 'Điều kiện', render: (_, x) => conditionText(x.conditions, plans.data ?? [], blocks) },
        ...(manage ? [{ width: 140, render: (_: unknown, x: Discount) => <Space>
          <Button size="small" onClick={() => setDisc(x)}>Sửa</Button>
          <Popconfirm title={`Xoá chiết khấu ${x.name}?`} okText="Xoá" cancelText="Không"
            onConfirm={async () => { const r = await call(api.delete(`/re/projects/${project.id}/discounts/${x.id}`)); if (r) { message.success(r.deactivated ? 'Chiết khấu đã dùng nên chỉ tắt' : 'Đã xoá'); void discounts.reload() } }}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space> }] : []),
      ]} />
    <Alert style={{ marginTop: 12 }} type="info" showIcon title="Chiết khấu áp lần lượt theo thứ tự trên giá đã gồm VAT, chưa gồm kinh phí bảo trì. Điều kiện (phương án, số căn khách đang giữ, khách đã từng mua) được hệ thống kiểm, sale không tự khai được." />
    <PlanModal project={project} plan={plan} onClose={() => setPlan(null)} onSaved={() => { setPlan(null); void plans.reload() }} />
    <DiscountModal project={project} plans={plans.data ?? []} discount={disc} onClose={() => setDisc(null)} onSaved={() => { setDisc(null); void discounts.reload() }} />
  </div>
}

function PlanSchedule({ plan }: { plan: Plan }) {
  return <Table size="small" rowKey={(r) => `${r.label}-${r.due.type}`} pagination={false} dataSource={plan.installments.map((i, k) => ({ ...i, k }))}
    columns={[
      { title: 'Đợt', render: (_, r) => r.k + 1, width: 50 },
      { title: 'Nội dung', dataIndex: 'label' },
      { title: 'Mức', width: 160, render: (_, r) => (r.percent !== null ? `${num(r.percent, 2)}%` : `${vnd(r.amountVnd)} (trừ vào đợt sau)`) },
      { title: 'Hạn', width: 200, render: (_, r) => dueText(r.due) },
      { title: '', width: 150, render: (_, r) => (r.loan ? <Tag color="blue">Ngân hàng giải ngân</Tag> : null) },
    ]} />
}

type InstForm = { label: string; mode: 'percent' | 'amount'; value: number; dueType: Due['type']; days?: number; milestone?: string; date?: dayjs.Dayjs; loan?: boolean }
const toInstForm = (i: Installment): InstForm => ({
  label: i.label, mode: i.percent !== null ? 'percent' : 'amount', value: (i.percent ?? i.amountVnd) as number, dueType: i.due.type, loan: i.loan,
  ...(i.due.type === 'days' ? { days: i.due.days } : i.due.type === 'milestone' ? { milestone: i.due.milestone } : { date: dayjs(i.due.date) }),
})
const fromInstForm = (f: InstForm): Installment => ({
  label: f.label, percent: f.mode === 'percent' ? f.value : null, amountVnd: f.mode === 'amount' ? f.value : null, loan: !!f.loan,
  due: f.dueType === 'days' ? { type: 'days', days: f.days ?? 0 } : f.dueType === 'milestone' ? { type: 'milestone', milestone: f.milestone ?? '' } : { type: 'date', date: f.date ? f.date.format('YYYY-MM-DD') : '' },
})

function PlanModal({ project, plan, onClose, onSaved }: { project: Project; plan: Partial<Plan> | null; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const kind = Form.useWatch('kind', form)
  const insts: InstForm[] | undefined = Form.useWatch('installments', form)
  const total = (insts ?? []).reduce((a, i) => a + (i?.mode === 'percent' ? Number(i.value) || 0 : 0), 0)
  useEffect(() => {
    if (!plan) return
    form.setFieldsValue({
      name: plan.name, kind: plan.kind ?? 'standard', note: plan.note, active: plan.active ?? true,
      installments: plan.installments?.length ? plan.installments.map(toInstForm) : [{ label: 'Đặt cọc', mode: 'amount', value: 50_000_000, dueType: 'days', days: 0 }, { label: 'Đợt 1', mode: 'percent', value: 100, dueType: 'days', days: 15 }],
      loan: plan.loan ?? { maxPct: 70, ratePct: 9, months: 240, graceMonths: 0 },
    })
  }, [plan, form])
  const save = async () => {
    const v = await form.validateFields()
    setBusy(true)
    try {
      const body = { name: v.name, kind: v.kind, note: v.note || null, active: v.active, installments: (v.installments as InstForm[]).map(fromInstForm), loan: v.kind === 'loan' ? v.loan : null }
      const ok = plan?.id ? await call(api.put(`/re/projects/${project.id}/payment-plans/${plan.id}`, body), 'Đã lưu phương án') : await call(api.post(`/re/projects/${project.id}/payment-plans`, body), 'Đã thêm phương án')
      if (ok) onSaved()
    } finally { setBusy(false) }
  }
  return <Modal open={!!plan} title={plan?.id ? `Sửa phương án ${plan.name}` : 'Thêm phương án thanh toán'} width={920} onCancel={onClose} onOk={save} confirmLoading={busy} okText="Lưu" cancelText="Hủy" destroyOnHidden className="plan-modal">
    <Form form={form} layout="vertical">
      <Space.Compact block>
        <Form.Item name="name" label="Tên phương án" style={{ width: '45%' }} rules={[{ required: true, message: 'Nhập tên' }]}><Input maxLength={100} placeholder="Chuẩn theo tiến độ" /></Form.Item>
        <Form.Item name="kind" label="Loại" style={{ width: '35%' }}><Select options={Object.entries(PLAN_KIND).map(([value, label]) => ({ value, label }))} /></Form.Item>
        <Form.Item name="active" label="Đang dùng" valuePropName="checked" style={{ width: '20%' }}><Switch /></Form.Item>
      </Space.Compact>
      <Form.List name="installments">
        {(fields, { add, remove }) => <>
          <Table size="small" pagination={false} dataSource={fields} rowKey="key" className="plan-installments"
            columns={[
              { title: '#', width: 36, render: (_, f) => f.name + 1 },
              { title: 'Nội dung', render: (_, f) => <Form.Item name={[f.name, 'label']} noStyle rules={[{ required: true, message: 'Nhập tên đợt' }]}><Input maxLength={100} placeholder="Đợt 1: ký HĐMB" /></Form.Item> },
              { title: 'Mức', width: 230, render: (_, f) => <Space.Compact block>
                <Form.Item name={[f.name, 'mode']} noStyle><Select style={{ width: 80 }} options={[{ value: 'percent', label: '%' }, { value: 'amount', label: '₫' }]} /></Form.Item>
                <Form.Item name={[f.name, 'value']} noStyle rules={[{ required: true, message: 'Nhập mức' }]}><InputNumber min={0} style={{ width: 150 }} {...numInputProps(insts?.[f.name]?.mode === 'percent' ? 2 : 0)} /></Form.Item>
              </Space.Compact> },
              { title: 'Hạn', width: 290, render: (_, f) => <Space.Compact block>
                <Form.Item name={[f.name, 'dueType']} noStyle><Select style={{ width: 130 }} options={[{ value: 'days', label: 'Ngày sau cọc' }, { value: 'milestone', label: 'Theo mốc' }, { value: 'date', label: 'Ngày cố định' }]} /></Form.Item>
                {insts?.[f.name]?.dueType === 'milestone' ? <Form.Item name={[f.name, 'milestone']} noStyle rules={[{ required: true, message: 'Nhập mốc' }]}><Input style={{ width: 160 }} placeholder="Cất nóc" maxLength={100} /></Form.Item>
                  : insts?.[f.name]?.dueType === 'date' ? <Form.Item name={[f.name, 'date']} noStyle rules={[{ required: true, message: 'Chọn ngày' }]}><DatePicker format="DD/MM/YYYY" style={{ width: 160 }} /></Form.Item>
                    : <Form.Item name={[f.name, 'days']} noStyle><InputNumber min={0} max={3650} style={{ width: 160 }} suffix="ngày" /></Form.Item>}
              </Space.Compact> },
              ...(kind === 'loan' ? [{ title: 'Ngân hàng', width: 90, render: (_: unknown, f: { name: number }) => <Form.Item name={[f.name, 'loan']} valuePropName="checked" noStyle><Checkbox /></Form.Item> }] : []),
              { width: 40, render: (_, f) => <Button type="text" icon={<MinusCircleOutlined />} onClick={() => remove(f.name)} /> },
            ]} />
          <Space style={{ marginTop: 8 }}>
            <Button icon={<PlusOutlined />} onClick={() => add({ label: `Đợt ${fields.length}`, mode: 'percent', value: 0, dueType: 'days', days: 30 })} className="add-installment">Thêm đợt</Button>
            <Tag color={Math.abs(total - 100) < 0.001 ? 'green' : 'red'} className="plan-total">Tổng % các đợt: {num(total, 3)}%</Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>Đợt số tiền cố định (như tiền cọc) được trừ vào đợt % ngay sau nó</Typography.Text>
          </Space>
        </>}
      </Form.List>
      {kind === 'loan' && <>
        <Divider titlePlacement="left" plain>Điều kiện vay (để ước tính số trả hàng tháng)</Divider>
        <Space.Compact block>
          <Form.Item name={['loan', 'bank']} label="Ngân hàng" style={{ width: '28%' }}><Input maxLength={100} /></Form.Item>
          <Form.Item name={['loan', 'maxPct']} label="Vay tối đa (%)" style={{ width: '18%' }} rules={[{ required: true }]}><InputNumber min={1} max={90} style={{ width: '100%' }} /></Form.Item>
          <Form.Item name={['loan', 'ratePct']} label="Lãi suất (%/năm)" style={{ width: '18%' }} rules={[{ required: true }]}><InputNumber min={0} max={30} step={0.1} style={{ width: '100%' }} /></Form.Item>
          <Form.Item name={['loan', 'months']} label="Thời hạn (tháng)" style={{ width: '18%' }} rules={[{ required: true }]}><InputNumber min={12} max={420} style={{ width: '100%' }} /></Form.Item>
          <Form.Item name={['loan', 'graceMonths']} label="Ân hạn (tháng)" style={{ width: '18%' }} tooltip="Số tháng chủ đầu tư hỗ trợ lãi 0% và ân hạn nợ gốc"><InputNumber min={0} max={60} style={{ width: '100%' }} /></Form.Item>
        </Space.Compact>
      </>}
      <Form.Item name="note" label="Ghi chú"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
    </Form>
  </Modal>
}

function DiscountModal({ project, plans, discount, onClose, onSaved }: { project: Project; plans: Plan[]; discount: Partial<Discount> | null; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const kind = Form.useWatch('kind', form)
  useEffect(() => {
    if (!discount) return
    const c = discount.conditions ?? {}
    form.setFieldsValue({
      name: discount.name, kind: discount.kind ?? 'percent', value: discount.value, stackable: discount.stackable ?? true, needsApproval: discount.needs_approval ?? false, active: discount.active ?? true,
      planIds: c.planIds ?? [], blockIds: c.blockIds ?? [], minUnits: c.minUnits, returningCustomer: !!c.returningCustomer,
      validFrom: c.validFrom ? dayjs(c.validFrom) : undefined, validTo: c.validTo ? dayjs(c.validTo) : undefined,
    })
  }, [discount, form])
  const save = async () => {
    const v = await form.validateFields()
    setBusy(true)
    try {
      const conditions: Conditions = {
        ...(v.planIds?.length ? { planIds: v.planIds } : {}), ...(v.blockIds?.length ? { blockIds: v.blockIds } : {}), ...(v.minUnits ? { minUnits: v.minUnits } : {}),
        ...(v.returningCustomer ? { returningCustomer: true } : {}), ...(v.validFrom ? { validFrom: v.validFrom.format('YYYY-MM-DD') } : {}), ...(v.validTo ? { validTo: v.validTo.format('YYYY-MM-DD') } : {}),
      }
      const body = { name: v.name, kind: v.kind, value: v.value, stackable: v.stackable, needsApproval: v.needsApproval, active: v.active, conditions }
      const ok = discount?.id ? await call(api.put(`/re/projects/${project.id}/discounts/${discount.id}`, body), 'Đã lưu chiết khấu') : await call(api.post(`/re/projects/${project.id}/discounts`, body), 'Đã thêm chiết khấu')
      if (ok) onSaved()
    } finally { setBusy(false) }
  }
  return <Modal open={!!discount} title={discount?.id ? `Sửa chiết khấu ${discount.name}` : 'Thêm chiết khấu'} width={640} onCancel={onClose} onOk={save} confirmLoading={busy} okText="Lưu" cancelText="Hủy" destroyOnHidden className="discount-modal">
    <Form form={form} layout="vertical">
      <Space.Compact block>
        <Form.Item name="name" label="Tên chiết khấu" style={{ width: '50%' }} rules={[{ required: true, message: 'Nhập tên' }]}><Input maxLength={100} placeholder="Thanh toán nhanh" /></Form.Item>
        <Form.Item name="kind" label="Theo" style={{ width: '20%' }}><Select options={[{ value: 'percent', label: '%' }, { value: 'amount', label: 'Số tiền' }]} /></Form.Item>
        <Form.Item name="value" label="Mức" style={{ width: '30%' }} rules={[{ required: true, message: 'Nhập mức' }]}><InputNumber min={0} max={kind === 'percent' ? 50 : undefined} style={{ width: '100%' }} {...numInputProps(kind === 'percent' ? 2 : 0)} /></Form.Item>
      </Space.Compact>
      <Space wrap size="large">
        <Form.Item name="stackable" label="Cộng dồn với chiết khấu khác" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item name="needsApproval" label="Cần quản lý xác nhận" valuePropName="checked" tooltip="Ví dụ khách VIP, người nhà chủ đầu tư: phiếu có chiết khấu này chờ quản lý duyệt"><Switch /></Form.Item>
        <Form.Item name="active" label="Đang dùng" valuePropName="checked"><Switch /></Form.Item>
      </Space>
      <Divider titlePlacement="left" plain>Điều kiện (để trống = mọi căn)</Divider>
      <Form.Item name="planIds" label="Chỉ khi chọn phương án"><Select mode="multiple" allowClear options={plans.map((p) => ({ value: p.id, label: p.name }))} /></Form.Item>
      <Form.Item name="blockIds" label="Chỉ cho block"><Select mode="multiple" allowClear options={(project.blocks ?? []).map((b) => ({ value: b.id, label: b.name }))} /></Form.Item>
      <Space.Compact block>
        <Form.Item name="minUnits" label="Khách mua từ (căn)" style={{ width: '34%' }} tooltip="Đếm số căn khách đang giữ chỗ hoặc có phiếu tính giá còn hạn trong dự án"><InputNumber min={2} max={100} style={{ width: '100%' }} /></Form.Item>
        <Form.Item name="validFrom" label="Từ ngày" style={{ width: '33%' }}><DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} /></Form.Item>
        <Form.Item name="validTo" label="Đến ngày" style={{ width: '33%' }}><DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} /></Form.Item>
      </Space.Compact>
      <Form.Item name="returningCustomer" valuePropName="checked"><Checkbox>Chỉ khách đã từng mua (có đơn đã xác nhận)</Checkbox></Form.Item>
    </Form>
  </Modal>
}

// ---------- Hiển thị kết quả tính ----------

export function CalcView({ calc, areaNet }: { calc: Calc; areaNet?: number | null }) {
  const hasBank = calc.schedule.some((r) => r.bankVnd > 0)
  return <div className="calc-view">
    <Descriptions column={1} size="small" bordered items={[
      { label: 'Giá niêm yết (gồm VAT, KPBT)', children: vnd(calc.priceVnd) },
      ...(calc.maintenanceVnd ? [{ label: 'Kinh phí bảo trì (không chiết khấu)', children: vnd(calc.maintenanceVnd) }] : []),
      ...calc.discounts.map((x) => ({ label: `Chiết khấu: ${x.name}${x.kind === 'percent' ? ` (${num(x.value, 2)}%)` : ''}`, children: <span style={{ color: '#cf1322' }}>-{vnd(x.amountVnd)}</span> })),
      ...(calc.extraDiscountVnd ? [{ label: `Chiết khấu thêm (${num(calc.extraPct, 3)}%)`, children: <span style={{ color: '#cf1322' }}>-{vnd(calc.extraDiscountVnd)}</span> }] : []),
      { label: <b>Giá sau chiết khấu</b>, children: <b className="calc-net">{vnd(calc.netVnd)}</b> },
      ...(calc.discountVnd ? [{ label: 'Tổng chiết khấu', children: `${vnd(calc.discountVnd)} (${num(calc.discountPct, 3)}%)` }] : []),
      ...(calc.maintenanceVnd ? [{ label: 'Tổng khách thanh toán (gồm KPBT)', children: vnd(calc.totalPayableVnd) }] : []),
      ...(areaNet ? [{ label: 'Đơn giá / m² thông thủy', children: vnd(Math.round(calc.netVnd / areaNet)) }] : []),
    ]} />
    {calc.schedule.length > 0 && <Table<ScheduleRow> style={{ marginTop: 12 }} size="small" rowKey="no" pagination={false} dataSource={calc.schedule} className="calc-schedule"
      columns={[
        { title: 'Đợt', dataIndex: 'no', width: 46 },
        { title: 'Nội dung', dataIndex: 'label', render: (v, r) => <>{v}{r.note && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.note}</div>}</> },
        { title: 'Tỷ lệ', dataIndex: 'percent', width: 70, align: 'right', render: (v) => (v === null ? '' : `${num(v, 2)}%`) },
        { title: 'Hạn', width: 130, render: (_, r) => (r.dueDate ? d(r.dueDate) : r.dueText) },
        { title: hasBank ? 'Khách trả' : 'Số tiền', width: 150, align: 'right', render: (_, r) => vnd(r.customerVnd) },
        ...(hasBank ? [{ title: 'Ngân hàng', width: 150, align: 'right' as const, render: (_: unknown, r: ScheduleRow) => (r.bankVnd ? vnd(r.bankVnd) : '') }] : []),
      ]} />}
    {calc.loan && <Alert style={{ marginTop: 12 }} type="info" showIcon className="calc-loan"
      title={`Vay ${vnd(calc.loan.loanVnd)} (${num(calc.loan.loanPct, 2)}%), ${calc.loan.months} tháng, lãi ${num(calc.loan.ratePct, 2)}%/năm${calc.loan.graceMonths ? `, ân hạn ${calc.loan.graceMonths} tháng` : ''}`}
      description={`Trả tháng đầu khoảng ${vnd(calc.loan.firstPaymentVnd)}, tháng cuối ${vnd(calc.loan.lastPaymentVnd)}, tổng lãi ${vnd(calc.loan.totalInterestVnd)} (dư nợ giảm dần, ước tính)`} />}
  </div>
}

// ---------- Lập phiếu tính giá (từ bảng hàng) ----------

type Preview = { calc: Calc; approval: { level: 'manager' | 'owner' | null; reason: string | null }; availableDiscounts: Discount[]; plans: Plan[]; unitsCount: number; returningCustomer: boolean; unit: { areaNet: number | null }; settings: { freeExtraPct: number; managerMaxExtraPct: number } }

export function PriceSheetModal({ open, unit, onClose }: { open: boolean; unit: { id: string; sku: string; price_vnd: number }; onClose: () => void }) {
  const [planId, setPlanId] = useState<string | null>(null)
  const [discountIds, setDiscountIds] = useState<string[]>([])
  const [extra, setExtra] = useState<number | null>(null)
  const [reason, setReason] = useState('')
  const [contactId, setContactId] = useState<string | null>(null)
  const [depositDate, setDepositDate] = useState<dayjs.Dayjs>(dayjs())
  const [loanPct, setLoanPct] = useState<number | null>(null)
  const [pv, setPv] = useState<Preview | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<Sheet | null>(null)
  const [text, setText] = useState<string | null>(null)
  const seq = useRef(0)
  const body = useMemo(() => ({
    productId: unit.id, planId, discountIds, extraDiscountVnd: extra ?? 0, extraReason: reason || null, contactId, depositDate: depositDate.format('YYYY-MM-DD'), loanPct,
  }), [unit.id, planId, discountIds, extra, reason, contactId, depositDate, loanPct])
  useEffect(() => {
    if (!open || saved) return
    const n = ++seq.current
    const t = setTimeout(async () => {
      try {
        const r = (await api.post('/re/price-sheets/preview', { ...body, extraReason: body.extraReason ?? (body.extraDiscountVnd ? 'xem trước' : null) })).data as Preview
        if (n !== seq.current) return
        setPv(r); setErr(null)
        if (planId === null && r.plans.length) setPlanId(r.plans[0]!.id)
      } catch (e) { if (n === seq.current) setErr(errorText(e)) }
    }, 250)
    return () => clearTimeout(t)
  }, [open, body, saved, planId])
  const reset = () => { setSaved(null); setText(null); setPv(null); setErr(null); setPlanId(null); setDiscountIds([]); setExtra(null); setReason(''); setContactId(null); setLoanPct(null) }
  const close = () => { reset(); onClose() }
  const save = async () => {
    setBusy(true)
    try {
      const r = await call<Sheet>(api.post('/re/price-sheets', body))
      if (r) { setSaved(r); message.success(r.status === 'pending' ? 'Đã lưu phiếu, đang chờ duyệt chiết khấu' : `Đã lưu phiếu ${r.code}`) }
    } finally { setBusy(false) }
  }
  const send = async () => {
    if (!saved) return
    const r = await call<{ text: string }>(api.post(`/re/price-sheets/${saved.id}/send`, { contactId }), contactId ? 'Đã lưu PDF vào hồ sơ khách' : undefined)
    if (r) { setText(r.text); try { await navigator.clipboard.writeText(r.text) } catch { /* trình duyệt chặn: tự chép */ } }
  }
  const plan = pv?.plans.find((p) => p.id === planId)
  const toggle = (id: string, on: boolean) => setDiscountIds((xs) => (on ? [...xs, id] : xs.filter((x) => x !== id)))
  return <Modal open={open} onCancel={close} width={980} title={`Phiếu tính giá căn ${unit.sku}`} className="price-sheet-modal" destroyOnHidden
    footer={saved
      ? <Space>
        <Button onClick={close}>Đóng</Button>
        {saved.status !== 'pending' && <Button icon={<FilePdfOutlined />} onClick={() => void openSheetPdf(saved.id)} className="sheet-pdf">Xem PDF</Button>}
        {saved.status !== 'pending' && <Button type="primary" icon={<SendOutlined />} onClick={send} className="sheet-send">{contactId ? 'Gửi khách và lưu hồ sơ' : 'Soạn tin gửi khách'}</Button>}
      </Space>
      : <Space><Button onClick={close}>Đóng</Button><Button type="primary" loading={busy} disabled={!pv || !!err} onClick={save} className="sheet-save">
        {pv?.approval.level ? `Lưu và gửi ${LEVEL[pv.approval.level]!.toLowerCase()}` : 'Lưu phiếu'}</Button></Space>}>
    {saved ? <>
      <Alert type={saved.status === 'pending' ? 'warning' : 'success'} showIcon className="sheet-saved"
        title={saved.status === 'pending' ? `Phiếu ${saved.code} đang chờ ${LEVEL[saved.approval_level!]!.toLowerCase()}` : `Đã lưu phiếu ${saved.code}, hiệu lực đến ${d(saved.valid_until)}`}
        description={saved.status === 'pending' ? `${saved.approval_reason ?? ''}. Người duyệt đã được báo; duyệt xong anh/chị in và gửi khách ở mục Phiếu tính giá.` : 'Xem PDF để gửi Zalo, hoặc bấm gửi khách để chép tin và lưu PDF vào hồ sơ khách.'} />
      {text && <pre className="sheet-text" style={{ whiteSpace: 'pre-wrap', background: 'var(--ant-color-fill-tertiary)', padding: 12, borderRadius: 8, fontFamily: 'inherit', marginTop: 12 }}>{text}</pre>}
      <div style={{ marginTop: 12 }}><CalcView calc={saved.snapshot.calc} areaNet={saved.snapshot.unit.areaNet} /></div>
    </> : <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
      <div style={{ flex: '1 1 340px', minWidth: 320 }}>
        <Typography.Text strong>Khách hàng</Typography.Text>
        <ContactSelect value={contactId ?? undefined} onChange={(v: any) => setContactId(v ?? null)} allowClear placeholder="Chọn khách (để xét chiết khấu mua nhiều căn, khách quen)" style={{ width: '100%', margin: '4px 0 12px' }} />
        <Typography.Text strong>Phương án thanh toán</Typography.Text>
        <Select value={planId ?? undefined} onChange={(v) => { setPlanId(v ?? null); setLoanPct(null) }} allowClear placeholder="Chưa có phương án" style={{ width: '100%', margin: '4px 0 12px' }} className="sheet-plan"
          options={(pv?.plans ?? []).map((p) => ({ value: p.id, label: `${p.name} · ${PLAN_KIND[p.kind]}` }))} />
        {plan?.loan && <Space style={{ marginBottom: 12 }}>
          <span>Tỷ lệ vay</span>
          <InputNumber min={0} max={plan.loan.maxPct} value={loanPct ?? plan.loan.maxPct} onChange={(v) => setLoanPct(v)} suffix="%" style={{ width: 110 }} />
          <Typography.Text type="secondary">tối đa {num(plan.loan.maxPct)}%</Typography.Text>
        </Space>}
        <div><Typography.Text strong>Ngày cọc dự kiến</Typography.Text></div>
        <DatePicker value={depositDate} onChange={(v) => v && setDepositDate(v)} format="DD/MM/YYYY" disabledDate={(x) => x.isBefore(dayjs(), 'day')} style={{ margin: '4px 0 12px' }} allowClear={false} />
        <div><Typography.Text strong>Chiết khấu</Typography.Text>{pv && <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>Khách đang có {pv.unitsCount} căn trong dự án{pv.returningCustomer ? ', khách đã từng mua' : ''}</Typography.Text>}</div>
        <div className="sheet-discounts" style={{ margin: '4px 0 12px' }}>
          {(pv?.availableDiscounts ?? []).length === 0 && <Typography.Text type="secondary">Dự án chưa có chiết khấu</Typography.Text>}
          {(pv?.availableDiscounts ?? []).map((x) => {
            const on = discountIds.includes(x.id)
            return <div key={x.id}>
              <Tooltip title={x.blocker ?? undefined}>
                <Checkbox checked={on} disabled={!!x.blocker && !on} onChange={(e) => toggle(x.id, e.target.checked)} data-discount={x.name}>
                  {x.name} ({discountText(x)}){x.needs_approval && <Tag color="gold" style={{ marginLeft: 6 }}>Cần duyệt</Tag>}{!x.stackable && <Tag style={{ marginLeft: 6 }}>Không cộng dồn</Tag>}
                  {x.blocker && <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 6 }}>{x.blocker}</Typography.Text>}
                </Checkbox>
              </Tooltip>
            </div>
          })}
        </div>
        <Typography.Text strong>Chiết khấu thêm</Typography.Text>
        {pv && <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>Tới {num(pv.settings.freeExtraPct, 2)}% không cần duyệt, tới {num(pv.settings.managerMaxExtraPct, 2)}% quản lý duyệt, cao hơn chủ duyệt</Typography.Text>}
        <InputNumber value={extra} onChange={(v) => setExtra(v)} min={0} style={{ width: '100%', margin: '4px 0 8px' }} {...numInputProps(0)} suffix="₫" placeholder="0" className="sheet-extra" />
        {!!extra && <Input.TextArea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} placeholder="Lý do để người duyệt xem (bắt buộc)" className="sheet-extra-reason" />}
      </div>
      <div style={{ flex: '1 1 480px', minWidth: 420 }}>
        {err && <Alert type="error" showIcon title={err} style={{ marginBottom: 12 }} className="sheet-error" />}
        {!pv && !err && <Spin />}
        {pv && <>
          {pv.approval.level && <Alert type="warning" showIcon style={{ marginBottom: 12 }} className="sheet-needs-approval" title={`Cần ${LEVEL[pv.approval.level]!.toLowerCase()}`} description={pv.approval.reason} />}
          <CalcView calc={pv.calc} areaNet={pv.unit.areaNet} />
        </>}
      </div>
    </div>}
  </Modal>
}

// ---------- Ngưỡng duyệt chiết khấu ----------

export function PricingSettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useLoad<{ rePricing: { freeExtraPct: number; managerMaxExtraPct: number; sheetValidDays: number } }>(open ? '/commerce/settings' : null)
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (s.data) form.setFieldsValue(s.data.rePricing) }, [s.data, form])
  const save = async () => {
    const v = await form.validateFields()
    setBusy(true)
    try { if (await call(api.patch('/commerce/settings', { rePricing: v }), 'Đã lưu ngưỡng duyệt')) onClose() } finally { setBusy(false) }
  }
  return <Modal open={open} title="Duyệt chiết khấu và hạn phiếu tính giá" onCancel={onClose} onOk={save} confirmLoading={busy} okText="Lưu" cancelText="Hủy" destroyOnHidden className="pricing-settings-modal">
    {s.loading ? <Spin /> : <Form form={form} layout="vertical">
      <Form.Item name="freeExtraPct" label="Chiết khấu thêm không cần duyệt (tới % giá căn)" rules={[{ required: true }]}><InputNumber min={0} max={20} step={0.1} suffix="%" style={{ width: 160 }} /></Form.Item>
      <Form.Item name="managerMaxExtraPct" label="Quản lý duyệt tới (% giá căn); cao hơn thì chỉ chủ duyệt" rules={[{ required: true }]}><InputNumber min={0} max={50} step={0.1} suffix="%" style={{ width: 160 }} /></Form.Item>
      <Form.Item name="sheetValidDays" label="Phiếu tính giá có hiệu lực (ngày)" rules={[{ required: true }]}><InputNumber min={1} max={60} style={{ width: 160 }} /></Form.Item>
      <Alert type="info" showIcon title="Chiết khấu trong chính sách dự án do chủ cấu hình nên không cần duyệt, trừ chiết khấu được đánh dấu cần xác nhận." />
    </Form>}
  </Modal>
}


