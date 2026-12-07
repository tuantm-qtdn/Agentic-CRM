import type { ReactNode } from 'react'
import { Alert, Button, Input } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import type { useServerList } from './useServerList'

export type ListColumn<T> = ColumnsType<T>[number] & { key: string; /** Cho phép sắp xếp phía server theo cột này. */ sortable?: boolean }

/**
 * Mẫu trang danh sách chuẩn: tiêu đề + ô tìm + bộ lọc + nút thao tác, bảng GridTable
 * (ẩn/hiện, kéo cột, ghim) với phân trang/sắp xếp phía server, trạng thái trên URL.
 */
export function ListPage<T extends object>(props: {
  title: ReactNode; sub?: ReactNode; gridKey: string; list: ReturnType<typeof useServerList<T>>
  columns: ListColumn<T>[]; searchPlaceholder?: string; filters?: ReactNode; actions?: ReactNode; rowKey?: string
  horizontalScroll?: boolean; toolbarBelowTitle?: boolean; toolbarClassName?: string; searchWidth?: number; titleExtra?: ReactNode
  /** Bấm một dòng (trừ khi bấm vào link/nút trong dòng). */
  onRowClick?: (row: T) => void
  /** Nội dung giữa tiêu đề và bảng, ví dụ các nút lọc nhanh có số đếm. */
  above?: ReactNode
  /** Mã cột ẩn sẵn khi người dùng chưa tự chỉnh cột (ví dụ trường tùy chỉnh đã có ở cột thuộc tính) */
  defaultHidden?: string[]
}) {
  const { list } = props
  const { sortOrderOf, ...table } = list.tableProps
  const columns = props.columns.map(({ sortable, ...c }) => (sortable ? { ...c, sorter: true, sortOrder: sortOrderOf(c.key) } : c))
  const toolbar = <>
    {props.filters}
    {props.searchPlaceholder !== undefined && (
      <Input.Search key={list.params.q ?? ''} allowClear placeholder={props.searchPlaceholder} defaultValue={list.params.q}
        style={{ width: props.searchWidth ?? 280 }} onSearch={(q) => list.set({ q })} />
    )}
    {props.actions}
  </>
  return (
    <>
      <PageTitle title={props.title} sub={props.sub} extra={props.toolbarBelowTitle ? props.titleExtra : toolbar} />
      {props.toolbarBelowTitle && <div className={`list-toolbar ${props.toolbarClassName ?? ''}`}>{toolbar}</div>}
      {props.above}
      {list.error && <Alert type="error" showIcon title={list.error} style={{ marginBottom: 12 }}
        action={<Button size="small" onClick={() => { void list.reload() }}>Tải lại danh sách</Button>} />}
      <GridTable<T> gridKey={props.gridKey} defaultHidden={props.defaultHidden} rowKey={props.rowKey ?? 'id'} size="small" columns={columns as any} {...table}
        className={props.horizontalScroll ? 'list-table-scroll' : undefined}
        tableLayout={props.horizontalScroll ? 'auto' : undefined} scroll={props.horizontalScroll ? { x: 'max-content' } : undefined}
        onRow={props.onRowClick ? (r) => ({ style: { cursor: 'pointer' }, onClick: (e) => { if (!(e.target as HTMLElement).closest('a,button')) props.onRowClick!(r) } }) : undefined} />
    </>
  )
}
