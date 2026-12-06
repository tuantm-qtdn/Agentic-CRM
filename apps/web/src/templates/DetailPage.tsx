import type { ReactNode } from 'react'
import { Alert, Button, Skeleton, Tabs } from 'antd'
import { useSearchParams } from 'react-router-dom'
import { PageTitle } from '../components/common'

export type DetailTab = { key: string; label: ReactNode; children: ReactNode; hidden?: boolean }

/** Mẫu trang chi tiết: tiêu đề + thao tác, các tab (tab đang mở nằm trên URL ?tab=). */
export function DetailPage(props: {
  title?: ReactNode; sub?: ReactNode; actions?: ReactNode; loading?: boolean; error?: string; onRetry?: () => void; tabs: DetailTab[]
}) {
  const [sp, setSp] = useSearchParams()
  const tabs = props.tabs.filter((t) => !t.hidden)
  const active = tabs.some((t) => t.key === sp.get('tab')) ? sp.get('tab')! : tabs[0]?.key
  if (props.error) return <Alert type="error" showIcon title={props.error}
    action={props.onRetry && <Button size="small" onClick={props.onRetry}>Thử lại</Button>} />
  if (props.loading && !props.title) return <Skeleton active />
  return (
    <>
      <PageTitle title={props.title} sub={props.sub} extra={props.actions} />
      <Tabs activeKey={active} items={tabs} destroyOnHidden={false}
        onChange={(k) => setSp((p) => { const n = new URLSearchParams(p); if (k === tabs[0]?.key) n.delete('tab'); else n.set('tab', k); return n }, { replace: true })} />
    </>
  )
}
