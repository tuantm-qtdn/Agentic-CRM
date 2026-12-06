import { useEffect, useState } from 'react'
import { Alert, Button, Card, Empty, Popconfirm, Select, Space, Switch, Table, Tabs, Tag, Typography } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import { api, errorText } from '../api'
import { can, useAuth } from '../auth'
import { message } from '../feedback'
import { dt, PLATFORM, vnd } from '../format'
import { BrandLogo } from '../components/BrandLogo'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'

const MO_STATUS: Record<string, [string, string]> = {
  pending: ['Chờ xác nhận', 'default'], confirmed: ['Chờ lấy hàng', 'blue'], shipping: ['Đang giao', 'cyan'], completed: ['Hoàn thành', 'green'], cancelled: ['Đã huỷ', 'red'], returned: ['Trả hàng', 'volcano'],
}
const PlatformTag = ({ v }: { v: string }) => <Tag icon={<BrandLogo id={v} size={13} />} className="platform-tag">{PLATFORM[v]?.[0] ?? v}</Tag>

type Shop = {
  id: string; platform: string; adapter: string; name: string; branch_id: string | null; owner_id: string | null; push_stock: boolean; status: string
  last_synced_at: string | null; last_error: string | null; branch_name: string | null; owner_name: string | null; needs_matching: number; unmatched_products: number; sync_failed: number
}
type Paged<T> = { items: T[]; total: number }

/** Ô chọn sản phẩm CRM (tìm theo tên/SKU) để khớp với sản phẩm sàn. */
function ProductPicker({ value, label, onChange }: { value: string | null; label?: string | null; onChange: (id: string | null) => void }) {
  const [q, setQ] = useState('')
  const [opts, setOpts] = useState<{ value: string; label: string }[]>([])
  useEffect(() => {
    const t = setTimeout(() => {
      api.get<any[]>('/products/picker', { params: { q: q || undefined, limit: 30 } })
        .then((r) => setOpts(r.data.map((p) => ({ value: p.id, label: p.sku ? `${p.name} (${p.sku})` : p.name })))).catch(() => undefined)
    }, 250)
    return () => clearTimeout(t)
  }, [q])
  const options = value && label && !opts.some((o) => o.value === value) ? [{ value, label }, ...opts] : opts
  return <Select showSearch allowClear filterOption={false} style={{ width: 280 }} placeholder="Chọn sản phẩm CRM" value={value ?? undefined} options={options}
    onSearch={setQ} onChange={(v) => onChange(v ?? null)} className="mp-product-picker" />
}

function ShopCard({ s, onChanged }: { s: Shop; onChanged: () => void }) {
  const { me } = useAuth()
  const admin = can(me, 'integration:configure')
  const branches = useLoad<{ id: string; name: string }[]>(admin && can(me, 'user:manage') ? '/admin/branches' : null)
  const users = useLoad<{ id: string; full_name: string }[]>(admin && can(me, 'user:manage') ? '/admin/users' : null)
  const [busy, setBusy] = useState<string>()
  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key)
    try { await fn(); message.success(ok); onChanged() } catch (e) { message.error(errorText(e)) } finally { setBusy(undefined) }
  }
  const patch = (body: Record<string, unknown>) => run('patch', () => api.patch(`/marketplaces/${s.id}`, body), 'Đã lưu')
  const mock = s.adapter.startsWith('mock')
  const mockOrder = (body: Record<string, unknown>, ok: string) => run('mock', async () => {
    const r = (await api.post(`/marketplaces/${s.id}/mock-order`, body)).data
    if (r.needsMatching) message.warning(`Đơn ${r.externalOrderId} có sản phẩm chưa khớp, chưa trừ kho`)
  }, ok)
  return (
    <Card size="small" className="mp-shop" title={<Space><PlatformTag v={s.platform} />{s.name}{mock && <Tag>Giả lập</Tag>}{s.status === 'error' && <Tag color="red">Lỗi đồng bộ</Tag>}</Space>}
      extra={<Space>
        {can(me, 'order:write') && <Button size="small" icon={<ReloadOutlined />} loading={busy === 'sync'} onClick={() => run('sync', () => api.post(`/marketplaces/${s.id}/sync`, {}), 'Đã đồng bộ')}>Đồng bộ</Button>}
        {admin && <Popconfirm title="Ngắt kết nối shop? Đơn đã về vẫn giữ nguyên." onConfirm={() => run('del', () => api.delete(`/marketplaces/${s.id}`), 'Đã ngắt kết nối')}><Button size="small" danger>Ngắt</Button></Popconfirm>}
      </Space>}>
      {s.last_error && <Alert type="error" showIcon style={{ marginBottom: 8 }} title={`Lần đồng bộ gần nhất lỗi: ${s.last_error}`} />}
      <Space wrap size={24}>
        <span>Kho sàn: {admin && branches.data
          ? <Select size="small" style={{ width: 180 }} placeholder="Chi nhánh mặc định" allowClear value={s.branch_id ?? undefined} className="mp-branch"
            options={branches.data.map((b) => ({ value: b.id, label: b.name }))} onChange={(v) => patch({ branchId: v ?? null })} />
          : <b>{s.branch_name ?? 'Chi nhánh mặc định'}</b>}</span>
        <span>Phụ trách đơn sàn: {admin && users.data
          ? <Select size="small" style={{ width: 180 }} placeholder="Chưa chọn" allowClear value={s.owner_id ?? undefined}
            options={users.data.map((u) => ({ value: u.id, label: u.full_name }))} onChange={(v) => patch({ ownerId: v ?? null })} />
          : <b>{s.owner_name ?? 'Chưa chọn'}</b>}</span>
        <span>Đẩy tồn kho lên sàn: <Switch size="small" checked={s.push_stock} disabled={!admin} onChange={(v) => patch({ pushStock: v })} /></span>
        <span style={{ color: 'var(--muted)' }}>Đồng bộ lần cuối: {s.last_synced_at ? dt(s.last_synced_at) : 'chưa'}</span>
      </Space>
      {(s.needs_matching > 0 || s.unmatched_products > 0) && <Alert type="warning" showIcon style={{ marginTop: 8 }} className="mp-unmatched"
        title={`${s.unmatched_products} sản phẩm sàn chưa khớp với sản phẩm CRM, ${s.needs_matching} đơn đang chờ khớp (chưa trừ kho). Khớp ở tab "Khớp sản phẩm".`} />}
      {s.sync_failed > 0 && <Alert type="error" showIcon style={{ marginTop: 8 }} className="mp-shop-sync-failed"
        title={`${s.sync_failed} đơn chưa cập nhật được theo sàn (thường do kho "${s.branch_name ?? 'chưa chọn'}" không đủ hàng). Xem và bấm "Thử lại" ở tab "Đơn sàn".`} />}
      {mock && can(me, 'order:write') && <Space wrap style={{ marginTop: 12 }}>
        <Typography.Text type="secondary">Thử luồng đơn sàn:</Typography.Text>
        <Button size="small" className="mp-mock-order" loading={busy === 'mock'} onClick={() => mockOrder({}, 'Đã nhận một đơn sàn giả')}>Tạo đơn giả</Button>
        <Button size="small" loading={busy === 'mock'} onClick={() => mockOrder({ unmatched: true }, 'Đã nhận một đơn có sản phẩm chưa khớp')}>Đơn có sản phẩm chưa khớp</Button>
      </Space>}
    </Card>
  )
}

function ShopsTab({ shops, reload }: { shops: Shop[]; reload: () => void }) {
  const { me } = useAuth()
  const [sp] = useSearchParams()
  const [busy, setBusy] = useState<string>()
  const connectMock = async (platform: string) => {
    setBusy(platform)
    try { await api.post('/marketplaces/mock', { platform }); message.success('Đã bật shop giả lập'); reload() } catch (e) { message.error(errorText(e)) } finally { setBusy(undefined) }
  }
  const connectReal = async (adapter: string) => {
    try { window.location.href = (await api.get<{ url: string }>(`/marketplaces/connect/${adapter}`)).data.url } catch (e) { message.error(errorText(e)) }
  }
  const result = sp.get('result')
  return (
    <Space orientation="vertical" style={{ width: '100%' }} size={12}>
      {result === 'connected' && <Alert type="success" showIcon title={`Đã kết nối: ${sp.get('names') ?? ''}`} />}
      {result === 'error' && <Alert type="error" showIcon title={sp.get('message') ?? 'Kết nối thất bại'} />}
      {can(me, 'integration:configure') && <Card size="small" title="Kết nối shop">
        <Space wrap>
          <Button icon={<BrandLogo id="shopee" />} onClick={() => connectReal('shopee')}>Kết nối Shopee</Button>
          <Button icon={<BrandLogo id="tiktok" />} onClick={() => connectReal('tiktok-shop')}>Kết nối TikTok Shop</Button>
          <Button className="mp-connect-mock-shopee" icon={<BrandLogo id="shopee" />} loading={busy === 'shopee'} onClick={() => connectMock('shopee')}>Bật shop Shopee giả lập</Button>
          <Button icon={<BrandLogo id="tiktok" />} loading={busy === 'tiktok_shop'} onClick={() => connectMock('tiktok_shop')}>Bật shop TikTok giả lập</Button>
        </Space>
        <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
          Kết nối thật cần nhập app đối tác (Partner ID/Key của Shopee, App Key/Secret của TikTok Shop) ở trang <Link to="/integrations">Tích hợp</Link>. Shop giả lập dùng để thử luồng đơn sàn.
        </Typography.Paragraph>
      </Card>}
      {shops.length ? shops.map((s) => <ShopCard key={s.id} s={s} onChanged={reload} />) : <Empty description="Chưa kết nối shop sàn nào" />}
    </Space>
  )
}

function OrdersTab({ shops, onChanged }: { shops: Shop[]; onChanged: () => void }) {
  const { me } = useAuth()
  const [params] = useSearchParams()
  const [f, setF] = useState<{ shopId?: string; needsMatching?: string; syncFailed?: string; status?: string; page: number }>(() => ({ page: 1, syncFailed: params.get('syncFailed') ? '1' : undefined }))
  const { data, loading, reload } = useLoad<Paged<any>>('/marketplaces/orders', { ...f, pageSize: 20 })
  const [retrying, setRetrying] = useState<string>()
  useRealtime((e) => { if (e.type.startsWith('order.')) { void reload(); onChanged() } })
  const retry = async (id: string) => {
    setRetrying(id)
    try {
      const r = (await api.post(`/marketplaces/orders/${id}/retry`, {})).data
      if (r.syncError) message.warning(`Vẫn chưa cập nhật được: ${r.syncError}`)
      else message.success('Đã cập nhật đơn theo trạng thái sàn')
      void reload(); onChanged()
    } catch (e) { message.error(errorText(e)) } finally { setRetrying(undefined) }
  }
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select allowClear placeholder="Shop" style={{ width: 200 }} value={f.shopId} options={shops.map((s) => ({ value: s.id, label: s.name }))} onChange={(shopId) => setF({ ...f, shopId, page: 1 })} />
        <Select allowClear placeholder="Trạng thái sàn" style={{ width: 160 }} value={f.status} options={Object.entries(MO_STATUS).map(([value, [label]]) => ({ value, label }))} onChange={(status) => setF({ ...f, status, page: 1 })} />
        <Button type={f.needsMatching ? 'primary' : 'default'} className="mp-filter-unmatched" onClick={() => setF({ ...f, needsMatching: f.needsMatching ? undefined : '1', page: 1 })}>Chờ khớp sản phẩm</Button>
        <Button type={f.syncFailed ? 'primary' : 'default'} className="mp-filter-sync-failed" onClick={() => setF({ ...f, syncFailed: f.syncFailed ? undefined : '1', page: 1 })}>Chưa cập nhật được</Button>
      </Space>
      <Table size="small" rowKey="id" loading={loading} dataSource={data?.items ?? []} className="mp-orders"
        pagination={{ current: f.page, pageSize: 20, total: data?.total ?? 0, onChange: (page) => setF({ ...f, page }) }}
        columns={[
          { key: 'ext', title: 'Mã đơn sàn', dataIndex: 'external_order_id', render: (v, r: any) => <><PlatformTag v={r.platform} />{v}</> },
          { key: 'shop', title: 'Shop', dataIndex: 'shop_name' },
          { key: 'status', title: 'Trạng thái sàn', dataIndex: 'status', render: (v) => <Tag color={MO_STATUS[v]?.[1]}>{MO_STATUS[v]?.[0] ?? v}</Tag> },
          { key: 'order', title: 'Đơn CRM', dataIndex: 'order_code', render: (v, r: any) => r.needs_matching ? <Tag color="warning">Chờ khớp sản phẩm</Tag> : v ? <Link to={`/orders?open=${r.order_id}`}>{v}</Link> : '—' },
          { key: 'sync', title: 'Đồng bộ', dataIndex: 'sync_error', render: (v, r: any) => v
            ? <Space orientation="vertical" size={4} className="mp-sync-error">
                <Tag color="error">Chưa cập nhật được</Tag>
                <Typography.Text type="danger" style={{ fontSize: 12 }}>{v}</Typography.Text>
                {can(me, 'order:write') && <Button size="small" loading={retrying === r.id} onClick={() => retry(r.id)}>Thử lại</Button>}
              </Space>
            : r.order_id ? <Tag color="success">Đã khớp trạng thái</Tag> : '—' },
          { key: 'contact', title: 'Người mua', dataIndex: 'contact_name', render: (v, r: any) => r.contact_id ? <Link to={`/contacts/${r.contact_id}`}>{v}</Link> : '—' },
          { key: 'total', title: 'Tổng tiền', dataIndex: 'total_vnd', align: 'right', render: (v) => vnd(v) },
          { key: 'placed', title: 'Đặt lúc', dataIndex: 'placed_at', render: (v) => dt(v) },
        ]} />
    </>
  )
}

function ItemsTab({ shops, onChanged }: { shops: Shop[]; onChanged: () => void }) {
  const { me } = useAuth()
  const [f, setF] = useState<{ shopId?: string; unmatched?: string; page: number }>({ page: 1 })
  const { data, loading, reload } = useLoad<Paged<any>>('/marketplaces/items', { ...f, pageSize: 20 })
  const match = async (id: string, productId: string | null) => {
    try { await api.patch(`/marketplaces/items/${id}`, { productId }); message.success(productId ? 'Đã khớp; đơn đang chờ được xử lý lại' : 'Đã bỏ khớp'); void reload(); onChanged() } catch (e) { message.error(errorText(e)) }
  }
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select allowClear placeholder="Shop" style={{ width: 200 }} value={f.shopId} options={shops.map((s) => ({ value: s.id, label: s.name }))} onChange={(shopId) => setF({ ...f, shopId, page: 1 })} />
        <Button type={f.unmatched ? 'primary' : 'default'} className="mp-items-unmatched" onClick={() => setF({ ...f, unmatched: f.unmatched ? undefined : '1', page: 1 })}>Chưa khớp</Button>
      </Space>
      <Table size="small" rowKey="id" loading={loading} dataSource={data?.items ?? []} className="mp-items"
        pagination={{ current: f.page, pageSize: 20, total: data?.total ?? 0, onChange: (page) => setF({ ...f, page }) }}
        columns={[
          { key: 'name', title: 'Sản phẩm trên sàn', dataIndex: 'name', render: (v, r: any) => <><PlatformTag v={r.platform} />{v}{r.external_sku && <div style={{ fontSize: 12, color: 'var(--muted)' }}>SKU sàn: {r.external_sku}</div>}</> },
          { key: 'shop', title: 'Shop', dataIndex: 'shop_name' },
          { key: 'product', title: 'Sản phẩm CRM', dataIndex: 'product_id', render: (v, r: any) => can(me, 'product:manage')
            ? <ProductPicker value={v} label={r.product_name} onChange={(id) => match(r.id, id)} />
            : v ? r.product_name : <Tag color="warning">Chưa khớp</Tag> },
          { key: 'by', title: 'Khớp bởi', dataIndex: 'matched_by', render: (v, r: any) => !r.product_id ? '—' : v === 'sku' ? 'Tự động theo SKU' : 'Chọn tay' },
        ]} />
    </>
  )
}

/** M12b: shop sàn TMĐT, đơn sàn và khớp sản phẩm sàn với sản phẩm CRM. */
export default function Marketplaces() {
  const { data, reload } = useLoad<{ shops: Shop[]; counts: { needsMatching: number; syncFailed: number } }>('/marketplaces')
  const [params] = useSearchParams()
  const [tab, setTab] = useState(() => ['shops', 'orders', 'items'].includes(params.get('tab') ?? '') ? params.get('tab')! : 'shops')
  const shops = data?.shops ?? []
  return (
    <div>
      <Typography.Title level={3} style={{ marginTop: 0 }}>Sàn TMĐT</Typography.Title>
      <Typography.Paragraph type="secondary">Đơn Shopee, TikTok Shop tự về mục Đơn hàng, trừ kho đúng chi nhánh của shop. Giá theo giá sàn, sàn thu hộ tiền nên không nhắc công nợ.</Typography.Paragraph>
      <Tabs activeKey={tab} onChange={setTab} items={[
        { key: 'shops', label: 'Shop', children: <ShopsTab shops={shops} reload={reload} /> },
        { key: 'orders', label: <>Đơn sàn{data?.counts.needsMatching ? <Tag color="warning" style={{ marginLeft: 6 }}>{data.counts.needsMatching} chờ khớp</Tag> : null}{data?.counts.syncFailed ? <Tag color="error" style={{ marginLeft: 6 }} className="mp-sync-failed-count">{data.counts.syncFailed} chưa cập nhật được</Tag> : null}</>, children: <OrdersTab shops={shops} onChanged={reload} /> },
        { key: 'items', label: 'Khớp sản phẩm', children: <ItemsTab shops={shops} onChanged={reload} /> },
      ]} />
    </div>
  )
}
