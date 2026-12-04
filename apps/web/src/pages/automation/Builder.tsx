import { useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Button, Drawer, Dropdown, Empty, Form, Grid, Input, InputNumber, Modal, Select, Space, Spin, Switch, Tag, Timeline, Tooltip, Typography } from 'antd'
import {
  ApartmentOutlined, DownloadOutlined, ExperimentOutlined, HistoryOutlined, MoreOutlined, PauseCircleOutlined, PlayCircleOutlined,
  RollbackOutlined, SaveOutlined, SettingOutlined,
} from '@ant-design/icons'
import { useNavigate, useParams } from 'react-router-dom'
import { api, API_URL, call, download, errorText } from '../../api'
import { can, useAuth } from '../../auth'
import { useCrumbTail } from '../../crumb'
import { dt, StatusTag } from '../../format'
import { message } from '../../feedback'
import { useLoad } from '../../useLoad'
import Canvas, { autoLayout } from '../../automation/Canvas'
import NodeConfig, { type Pickers } from '../../automation/NodeConfig'
import ContactPicker from '../../automation/ContactPicker'
import { defaultConfig, NODE_COLOR, newNodeId, OUTPUT_LABEL, outputsOf, summarize, WF_STATUS, type Catalog, type Issue, type WfDefinition, type WfNode } from '../../automation/model'

const issuesFromError = (e: any): Issue[] => (e?.response?.data?.issues ?? []).map((i: any) => ({ nodeId: i.path || undefined, message: i.message }))

/** Thử workflow (WF-03): chạy khô trên một khách, không ghi và không gửi gì. */
function TestModal({ open, onClose, id, def }: { open: boolean; onClose: () => void; id: string; def: WfDefinition }) {
  const [contactId, setContactId] = useState<string>()
  const [res, setRes] = useState<any>()
  const [busy, setBusy] = useState(false)
  const run = async () => { setBusy(true); setRes(await call(api.post(`/workflows/${id}/test`, { contactId, definition: def }))); setBusy(false) }
  const color = { ok: 'green', blocked: 'red', info: 'blue' } as Record<string, string>
  return (
    <Modal open={open} onCancel={onClose} title="Thử workflow" footer={null} width={620} destroyOnHidden>
      <Typography.Paragraph type="secondary">Chạy thử trên dữ liệu thật của một khách để xem từng bước sẽ làm gì. Không ghi dữ liệu, không gửi tin.</Typography.Paragraph>
      <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
        <ContactPicker value={contactId} onChange={setContactId} placeholder="Chọn khách để thử (để trống: lấy dữ liệu gần nhất)" />
        <Button type="primary" icon={<ExperimentOutlined />} loading={busy} onClick={run} data-testid="run-test">Thử</Button>
      </Space.Compact>
      {res && <>
        {res.issues?.length > 0 && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={`Còn ${res.issues.length} lỗi cấu hình, cần sửa trước khi bật`} />}
        {res.subject?.contactName && <div style={{ marginBottom: 8 }}>Khách: <b>{res.subject.contactName}</b></div>}
        <Timeline data-testid="test-steps" items={res.steps.map((s: any) => ({ color: color[s.status], content: <><b>{s.label}</b><div>{s.detail}</div>{s.output && <Typography.Text code style={{ whiteSpace: 'pre-wrap' }}>{s.output}</Typography.Text>}</> }))} />
      </>}
    </Modal>
  )
}

/** Cài đặt chung: chống chạy lặp và vai trò được bấm chạy tay. */
function SettingsModal({ open, onClose, def, onChange, roles, readOnly }: { open: boolean; onClose: () => void; def: WfDefinition; onChange: (d: WfDefinition) => void; roles: { key: string; name: string }[]; readOnly: boolean }) {
  const s = def.settings
  return (
    <Modal open={open} onCancel={onClose} onOk={onClose} title="Cài đặt workflow" okText="Xong" cancelButtonProps={{ style: { display: 'none' } }}>
      <Form layout="vertical">
        <Form.Item label="Không chạy lại cho cùng một khách trong (phút)" extra="Chống vòng lặp khi hai workflow kích hoạt lẫn nhau. Mặc định 5 phút.">
          <InputNumber disabled={readOnly} min={0} max={10080} value={s.cooldownMinutes} onChange={(v) => onChange({ ...def, settings: { ...s, cooldownMinutes: v ?? 0 } })} />
        </Form.Item>
        <Form.Item label="Vai trò được bấm chạy tay" extra="Chủ cửa hàng và quản lý luôn được chạy.">
          <Select disabled={readOnly} mode="multiple" value={s.manualRoles} onChange={(manualRoles) => onChange({ ...def, settings: { ...s, manualRoles } })}
            options={roles.filter((r) => !['owner', 'manager'].includes(r.key)).map((r) => ({ value: r.key, label: r.name }))} />
        </Form.Item>
      </Form>
    </Modal>
  )
}

/** Trên điện thoại: xem các bước theo hàng dọc, bật hoặc tạm dừng (không sửa). */
function MobileView({ def, catalog, issues }: { def: WfDefinition; catalog: Catalog; issues: Issue[] }) {
  // Duyệt theo thứ tự từ trigger để hiện như một danh sách
  const order: WfNode[] = []
  const seen = new Set<string>()
  const visit = (id: string) => { if (seen.has(id)) return; seen.add(id); const n = def.nodes.find((x) => x.id === id); if (!n) return; order.push(n); def.edges.filter((e) => e.source === id).forEach((e) => visit(e.target)) }
  const trig = def.nodes.find((n) => n.type === 'trigger'); if (trig) visit(trig.id)
  return (
    <div data-testid="wf-mobile">
      <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Sửa sơ đồ trên máy tính. Trên điện thoại chỉ xem, bật hoặc tạm dừng." />
      {order.map((n, i) => {
        const into = def.edges.filter((e) => e.target === n.id && e.output !== 'next')
        return (
          <div key={n.id}>
            {i > 0 && <div className="wf-mobile-arrow">↓ {into.map((e) => OUTPUT_LABEL[e.output]).filter(Boolean).join(', ')}</div>}
            <div className="wf-mobile-step" style={{ borderColor: issues.some((x) => x.nodeId === n.id) ? 'var(--err)' : undefined }}>
              <span className="wf-dot" style={{ background: NODE_COLOR[n.type], marginTop: 6 }} />
              <div><b>{n.name || (n.type === 'trigger' ? 'Khi' : catalog.nodes.find((x) => x.type === n.type)?.label)}</b><div style={{ color: 'var(--muted)', fontSize: 13 }}>{summarize(n, catalog)}</div></div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** Trình dựng workflow kéo thả (WF-02): bảng bước bên trái, sơ đồ ở giữa, cấu hình bước bên phải. */
export default function Builder() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const { me } = useAuth()
  const screens = Grid.useBreakpoint()
  const mobile = !screens.lg
  const canManage = can(me, 'workflow:manage')
  const canPublish = can(me, 'workflow:publish')
  const wf = useLoad<any>(`/workflows/${id}`)
  const catalog = useLoad<Catalog>('/workflows/catalog')
  const pickers = useLoad<Pickers>(canManage ? '/workflows/pickers' : null)
  const [def, setDef] = useState<WfDefinition>()
  const [name, setName] = useState('')
  const [dirty, setDirty] = useState(false)
  const [issues, setIssues] = useState<Issue[]>([])
  const [sel, setSel] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [testOpen, setTestOpen] = useState(false)
  const [setOpen, setSetOpen] = useState(false)
  const [verOpen, setVerOpen] = useState(false)
  useCrumbTail(wf.data?.name)

  useEffect(() => {
    if (!wf.data) return
    setDef(wf.data.draft); setName(wf.data.name); setIssues(wf.data.issues ?? []); setDirty(false)
  }, [wf.data])
  // Rời trang khi còn thay đổi chưa lưu thì hỏi lại
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  const readOnly = !canManage || wf.data?.status === 'archived'
  const edit = (d: WfDefinition) => { setDef(d); setDirty(true) }
  const selected = def?.nodes.find((n) => n.id === sel)
  const hookUrl = useMemo(() => {
    const t: any = def?.nodes.find((n) => n.type === 'trigger')?.config
    return t?.kind === 'webhook' && t.hookToken ? `${API_URL}/api/v1/public/hooks/workflows/${me?.tenantId}/${id}?token=${t.hookToken}` : undefined
  }, [def, id, me?.tenantId])

  if (wf.error) return <Alert type="error" showIcon title={wf.error} />
  if (!wf.data || !def || !catalog.data) return <div style={{ padding: 60, textAlign: 'center' }}><Spin /></div>
  const w = wf.data
  const cat = catalog.data

  /** Thêm bước: đặt dưới bước đang chọn và nối từ ngả ra còn trống đầu tiên. */
  const addNode = (type: string) => {
    const from = selected ?? def.nodes[def.nodes.length - 1]
    const nid = newNodeId(def, type)
    const freeOut = from ? outputsOf(from.type).find((o) => !def.edges.some((e) => e.source === from.id && e.output === o)) : undefined
    const siblings = from ? def.edges.filter((e) => e.source === from.id).length : 0
    const node: WfNode = { id: nid, type, position: from ? { x: from.position.x + siblings * 270, y: from.position.y + 140 } : { x: 0, y: 0 }, config: defaultConfig(type) }
    const edges = from && freeOut ? [...def.edges, { id: `e_${from.id}_${freeOut}_${nid}`, source: from.id, target: nid, output: freeOut }] : def.edges
    edit({ ...def, nodes: [...def.nodes, node], edges }); setSel(nid)
  }

  const save = async (quiet = false) => {
    setBusy('save')
    try {
      const r = await api.patch(`/workflows/${id}`, { name, definition: def })
      setIssues(r.data.issues ?? []); setDirty(false)
      if (!quiet) message.success(r.data.issues?.length ? `Đã lưu nháp, còn ${r.data.issues.length} lỗi cần sửa trước khi bật` : 'Đã lưu nháp')
      return true
    } catch (e) { message.error(errorText(e)); setIssues(issuesFromError(e)); return false } finally { setBusy(undefined) }
  }
  const publish = async () => {
    if (dirty && !(await save(true))) return
    setBusy('publish')
    try {
      const r = await api.post(`/workflows/${id}/publish`)
      message.success(`Đã bật phiên bản ${r.data.active_version ?? ''}. Lần chạy đang dở vẫn theo phiên bản cũ.`)
      await wf.reload()
    } catch (e) {
      const list = issuesFromError(e)
      if (list.length) { setIssues(list); setSel(list.find((i) => i.nodeId)?.nodeId) }
      message.error(errorText(e))
    } finally { setBusy(undefined) }
  }
  const setStatus = async (status: 'active' | 'paused' | 'archived') => {
    const r = await call(api.post(`/workflows/${id}/status`, { status }), status === 'paused' ? 'Đã tạm dừng: lần chạy đang dở sẽ giữ nguyên chờ bật lại' : status === 'archived' ? 'Đã lưu trữ' : 'Đã bật lại')
    if (r) await wf.reload()
  }
  const restore = (v: number) => Modal.confirm({
    title: `Khôi phục phiên bản ${v} vào bản nháp?`, content: 'Bản nháp hiện tại sẽ bị thay. Cần bấm Bật để áp dụng.', okText: 'Khôi phục', cancelText: 'Thôi',
    onOk: async () => { const r = await call(api.post(`/workflows/${id}/versions/${v}/restore`), 'Đã khôi phục vào nháp'); if (r) { setVerOpen(false); await wf.reload() } },
  })

  const statusSwitch = canPublish && w.active_version && w.status !== 'archived' && w.status !== 'draft'
    ? <Switch data-testid="wf-toggle" checked={w.status === 'active'} checkedChildren="Bật" unCheckedChildren="Dừng" onChange={(on) => setStatus(on ? 'active' : 'paused')} />
    : null

  const head = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
      <ApartmentOutlined style={{ fontSize: 20, color: 'var(--p)' }} />
      {readOnly || mobile
        ? <Typography.Title level={4} style={{ margin: 0 }}>{w.name}</Typography.Title>
        : <Input value={name} onChange={(e) => { setName(e.target.value); setDirty(true) }} variant="borderless" style={{ fontSize: 18, fontWeight: 600, width: 340 }} aria-label="Tên workflow" />}
      <StatusTag map={WF_STATUS} value={w.status} />
      {w.active_version && <Tag>Đang chạy v{w.active_version}</Tag>}
      {dirty && <Tag color="gold">Chưa lưu</Tag>}
      {statusSwitch}
      <div style={{ flex: 1 }} />
      <Space wrap>
        <Button icon={<HistoryOutlined />} onClick={() => nav(`/automation/runs?workflowId=${id}`)}>Lần chạy</Button>
        {!mobile && canManage && <>
          <Button icon={<ExperimentOutlined />} onClick={() => setTestOpen(true)} data-testid="wf-test">Thử</Button>
          {!readOnly && <Button icon={<SaveOutlined />} loading={busy === 'save'} onClick={() => save()} disabled={!dirty} data-testid="wf-save">Lưu nháp</Button>}
          {!readOnly && canPublish && <Tooltip title={issues.length ? `Còn ${issues.length} lỗi cấu hình` : undefined}>
            <Button type="primary" icon={<PlayCircleOutlined />} loading={busy === 'publish'} onClick={publish} data-testid="wf-publish">{w.active_version ? 'Bật phiên bản mới' : 'Bật'}</Button>
          </Tooltip>}
          <Dropdown trigger={['click']} menu={{ items: [
            { key: 'set', icon: <SettingOutlined />, label: 'Cài đặt', onClick: () => setSetOpen(true) },
            { key: 'ver', icon: <RollbackOutlined />, label: `Phiên bản (${w.versions?.length ?? 0})`, onClick: () => setVerOpen(true) },
            ...(can(me, 'settings:manage') ? [{ key: 'exp', icon: <DownloadOutlined />, label: 'Xuất ra tệp', onClick: () => download(`/workflows/${id}/export`, {}, `${w.name}.workflow.json`) }] : []),
            ...(canPublish && w.status === 'active' ? [{ key: 'pause', icon: <PauseCircleOutlined />, label: 'Tạm dừng', onClick: () => setStatus('paused') }] : []),
            ...(canPublish && w.status !== 'archived' ? [{ type: 'divider' as const }, { key: 'arc', danger: true, label: 'Lưu trữ (hủy lần chạy dở)', onClick: () => Modal.confirm({ title: 'Lưu trữ workflow này?', content: 'Các lần chạy đang dở sẽ bị hủy.', okText: 'Lưu trữ', okButtonProps: { danger: true }, cancelText: 'Thôi', onOk: () => setStatus('archived') }) }] : []),
          ] }}><Button icon={<MoreOutlined />} aria-label="Thêm" /></Dropdown>
        </>}
      </Space>
    </div>
  )

  return (
    <>
      {head}
      {mobile ? <MobileView def={def} catalog={cat} issues={issues} /> : (
        <div className="wf-builder">
          <div className="wf-side wf-palette">
            {readOnly ? <Typography.Text type="secondary">{canManage ? 'Workflow đã lưu trữ, chỉ xem.' : 'Bạn chỉ có quyền xem.'}</Typography.Text> : <>
              <div className="wf-pal-h">Điều hướng</div>
              {cat.nodes.filter((n) => n.group === 'logic').map((n) => <button key={n.type} className="wf-pal-i" onClick={() => addNode(n.type)} data-testid={`add-${n.type}`}><span className="wf-dot" style={{ background: NODE_COLOR[n.type] }} />{n.label}</button>)}
              <div className="wf-pal-h" style={{ marginTop: 12 }}>Hành động</div>
              {cat.nodes.filter((n) => n.group === 'action').map((n) => <button key={n.type} className="wf-pal-i" onClick={() => addNode(n.type)} data-testid={`add-${n.type}`}><span className="wf-dot" style={{ background: NODE_COLOR[n.type] }} />{n.label}</button>)}
              <Button block size="small" style={{ marginTop: 12 }} onClick={() => edit(autoLayout(def))}>Sắp xếp lại sơ đồ</Button>
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 10 }}>Bấm một loại bước để thêm dưới bước đang chọn. Kéo từ chấm dưới một bước sang bước khác để nối. Chọn đường nối rồi bấm Delete để xóa.</Typography.Paragraph>
            </>}
          </div>
          <Canvas def={def} catalog={cat} issues={issues} readOnly={readOnly} selectedId={sel} onSelect={setSel} onChange={edit} />
          <div className="wf-side">
            {selected
              ? <NodeConfig key={selected.id} node={selected} catalog={cat} pickers={pickers.data} issues={issues} readOnly={readOnly} hookUrl={hookUrl}
                  onChange={(n) => edit({ ...def, nodes: def.nodes.map((x) => x.id === n.id ? n : x) })}
                  onDelete={() => { edit({ ...def, nodes: def.nodes.filter((x) => x.id !== selected.id), edges: def.edges.filter((e) => e.source !== selected.id && e.target !== selected.id) }); setSel(undefined) }} />
              : <>
                  <Typography.Text strong>Kiểm tra cấu hình</Typography.Text>
                  {issues.length
                    ? <div data-testid="wf-issues" style={{ marginTop: 6 }}>{issues.map((i, k) => (
                        <div key={k} className="ntf-row" style={{ cursor: i.nodeId ? 'pointer' : 'default' }} onClick={() => i.nodeId && setSel(i.nodeId)}>
                          <Badge status="error" text={<span style={{ fontSize: 13 }}>{i.nodeId && <b>{def.nodes.find((n) => n.id === i.nodeId)?.name ?? i.nodeId}: </b>}{i.message}</span>} />
                        </div>))}</div>
                    : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={dirty ? 'Lưu nháp để kiểm tra lại' : 'Không có lỗi. Có thể bật.'} />}
                  <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8 }}>Bấm vào một bước trên sơ đồ để cấu hình.</Typography.Paragraph>
                </>}
          </div>
        </div>
      )}
      {testOpen && <TestModal open={testOpen} onClose={() => setTestOpen(false)} id={id} def={def} />}
      <SettingsModal open={setOpen} onClose={() => setSetOpen(false)} def={def} onChange={edit} roles={pickers.data?.roles ?? []} readOnly={readOnly} />
      <Drawer open={verOpen} onClose={() => setVerOpen(false)} title="Phiên bản đã bật">
        {(w.versions ?? []).length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa bật lần nào" />}
        {(w.versions ?? []).map((v: any) => (
          <div key={v.version} className="ntf-row" style={{ cursor: 'default', padding: '10px 4px' }}>
            <div style={{ flex: 1 }}>
              <Space>v{v.version}{v.version === w.active_version && <Tag color="green">Đang chạy</Tag>}</Space>
              <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>{dt(v.published_at)}{v.published_by_name ? ` · ${v.published_by_name}` : ''}</div>
            </div>
            {canManage && !readOnly && <Button size="small" onClick={() => restore(v.version)}>Khôi phục vào nháp</Button>}
          </div>
        ))}
      </Drawer>
    </>
  )
}
