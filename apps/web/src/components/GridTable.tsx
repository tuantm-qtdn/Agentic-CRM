import { isValidElement, useMemo, useState, type ReactNode } from 'react'
import { Button, Checkbox, Popover, Table, Tooltip, type TableProps } from 'antd'
import { HolderOutlined, SettingOutlined } from '@ant-design/icons'
import { setGridPref, useGridPref, type GridPref } from '../gridPrefs'

/**
 * Bảng dùng chung có nút "Cột": mỗi người tự ẩn/hiện và kéo thả đổi thứ tự cột, lưu theo tài khoản.
 *
 * - Mã cột lấy từ `key`, nếu không có thì từ `dataIndex`, cuối cùng từ chữ tiêu đề. Mã phải ổn định vì cấu hình lưu theo mã.
 * - Cột không có mã, không có tiêu đề chữ (vd. cột thao tác) hoặc cột cố định (`fixed`) giữ nguyên vị trí và luôn hiện.
 * - Cột có tiêu đề 2 tầng được ẩn/di chuyển theo cả nhóm.
 * - Dòng tổng: dùng `totals` (giá trị theo mã cột) thay cho `summary` để dòng tổng tự khớp khi cột bị ẩn/đổi chỗ.
 */
export type GridTotals = { label: ReactNode; cells: Record<string, ReactNode>; style?: React.CSSProperties; fixed?: boolean }
type Props<T> = TableProps<T> & { gridKey: string; totals?: GridTotals | null; /** Cột ẩn sẵn khi người dùng chưa tự chỉnh cột */ defaultHidden?: string[] }

type Col = any

export const colId = (c: Col): string | undefined => {
  if (c.key != null && c.key !== '') return String(c.key)
  if (Array.isArray(c.dataIndex)) return c.dataIndex.join('.')
  if (c.dataIndex != null && c.dataIndex !== '') return String(c.dataIndex)
  const t = textOf(c.title).trim()
  return t ? 't:' + t.slice(0, 60) : undefined
}

/** Lấy chữ từ tiêu đề cột (có thể là phần tử React) để hiện trong danh sách cột. */
export function textOf(n: any): string {
  if (n == null || typeof n === 'boolean' || typeof n === 'function') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(textOf).join('')
  if (isValidElement(n)) return textOf((n.props as any)?.children)
  return ''
}

/** Áp cấu hình người dùng lên danh sách cột mặc định. Cột mới (chưa có trong cấu hình) đứng sau cột liền trước nó. */
export function applyPref(cols: Col[], pref?: GridPref): { all: Col[]; visible: Col[] } {
  const seen = new Set<string>(), dup = new Set<Col>()
  cols.forEach((c) => { const id = colId(c); if (id && seen.has(id)) dup.add(c); else if (id) seen.add(id) })
  const locked = (c: Col) => dup.has(c) || !colId(c) || !!c.fixed || !textOf(c.title).trim()
  const movable = cols.filter((c) => !locked(c))
  let ordered = movable
  if (pref?.order?.length) {
    const pos = new Map(pref.order.map((id, i) => [id, i]))
    ordered = movable.filter((c) => pos.has(colId(c)!)).sort((a, b) => pos.get(colId(a)!)! - pos.get(colId(b)!)!)
    movable.forEach((c, i) => {
      if (pos.has(colId(c)!)) return
      let j = i - 1
      while (j >= 0 && !ordered.includes(movable[j])) j--
      ordered.splice(j < 0 ? 0 : ordered.indexOf(movable[j]) + 1, 0, c)
    })
  }
  let k = 0
  const merged = cols.map((c) => (locked(c) ? c : ordered[k++]))
  const hidden = new Set(pref?.hidden || [])
  let visible = merged.filter((c) => locked(c) || !hidden.has(colId(c)!))
  if (movable.length && !visible.some((c) => !locked(c))) visible = merged // không để bảng mất hết cột
  return { all: ordered, visible }
}

function ColumnPanel({ gridKey, cols, pref }: { gridKey: string; cols: Col[]; pref?: GridPref }) {
  const [drag, setDrag] = useState<number>()
  const [over, setOver] = useState<number>()
  const ids = cols.map((c) => colId(c)!)
  const hidden = new Set((pref?.hidden || []).filter((h) => ids.includes(h)))
  const save = (order: string[], hid: Set<string>) => setGridPref(gridKey, { order, hidden: [...hid] })
  const toggle = (id: string, show: boolean) => {
    const h = new Set(hidden)
    if (show) h.delete(id); else if (h.size < ids.length - 1) h.add(id)
    save(ids, h)
  }
  const drop = (to: number) => {
    if (drag === undefined || drag === to) return
    const next = [...ids]
    const [m] = next.splice(drag, 1)
    next.splice(to, 0, m)
    save(next, hidden)
  }
  return (
    <div style={{ width: 240 }}>
      <div style={{ fontSize: 12, color: 'var(--subtle)', marginBottom: 6 }}>Tích để hiện cột, kéo thả để đổi thứ tự</div>
      <div style={{ maxHeight: 360, overflowY: 'auto' }}>
        {cols.map((c, i) => {
          const id = ids[i]
          return (
            <div key={id} draggable onDragStart={() => setDrag(i)} onDragEnd={() => { setDrag(undefined); setOver(undefined) }}
              onDragOver={(e) => { e.preventDefault(); setOver(i) }} onDrop={(e) => { e.preventDefault(); drop(i); setDrag(undefined); setOver(undefined) }}
              style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 4px', borderRadius: 4, cursor: 'grab',
                opacity: drag === i ? 0.4 : 1,
                borderTop: over === i && drag !== undefined && drag > i ? '2px solid var(--ant-color-primary, #0755B7)' : '2px solid transparent',
                borderBottom: over === i && drag !== undefined && drag < i ? '2px solid var(--ant-color-primary, #0755B7)' : '2px solid transparent' }}>
              <HolderOutlined style={{ color: 'var(--muted)' }} />
              <Checkbox checked={!hidden.has(id)} disabled={!hidden.has(id) && hidden.size >= ids.length - 1}
                onChange={(e) => toggle(id, e.target.checked)}>{textOf(c.title)}</Checkbox>
            </div>
          )
        })}
      </div>
      <div style={{ textAlign: 'right', marginTop: 8 }}>
        <Button size="small" disabled={!pref} onClick={() => setGridPref(gridKey, null)}>Về mặc định</Button>
      </div>
    </div>
  )
}

/** Chỉ lấy danh sách cột đã áp cấu hình (cho bảng không có tiêu đề, dùng chung cấu hình với một bảng khác). */
export function useGridColumns(gridKey: string, columns: Col[]): Col[] {
  const pref = useGridPref(gridKey)
  return useMemo(() => applyPref(columns, pref).visible, [columns, pref])
}

const leaves = (cols: Col[]): Col[] => cols.flatMap((c) => (c.children?.length ? leaves(c.children) : [c]))

export function GridTable<T extends object = any>({ gridKey, columns, totals, summary, defaultHidden, ...rest }: Props<T>) {
  const saved = useGridPref(gridKey)
  const dh = (defaultHidden ?? []).join(',')
  const pref = useMemo(() => saved ?? (dh ? { order: [], hidden: dh.split(',') } as GridPref : undefined), [saved, dh])
  const { all, visible } = useMemo(() => applyPref((columns || []) as Col[], pref), [columns, pref])
  const [open, setOpen] = useState(false)

  const finalCols = useMemo(() => {
    if (!all.length) return visible
    const btn = (
      <Popover trigger="click" placement="bottomRight" open={open} onOpenChange={setOpen} title="Cột hiển thị"
        content={<ColumnPanel gridKey={gridKey} cols={all} pref={pref} />}>
        <Tooltip title="Ẩn hiện, sắp xếp cột"><Button size="small" type="text" icon={<SettingOutlined />} onClick={(e) => e.stopPropagation()} /></Tooltip>
      </Popover>
    )
    const last = visible[visible.length - 1]
    if (last && !textOf(last.title).trim() && !last.children)
      return [...visible.slice(0, -1), { ...last, title: <div style={{ textAlign: 'right' }}>{btn}</div> }]
    return [...visible, { key: '__cols', width: 40, align: 'center', fixed: visible.some((c) => c.fixed === 'right') ? 'right' : undefined,
      title: btn, render: () => null }]
  }, [all, visible, open, pref, gridKey])

  const sum = totals === undefined ? summary : totals === null ? undefined : () => {
    const ls = leaves(finalCols)
    const ex = rest.expandable
    const off = (rest.rowSelection ? 1 : 0) + (ex?.expandedRowRender && ex.showExpandColumn !== false ? 1 : 0)
    const vals = ls.map((c) => { const id = colId(c); return id ? totals.cells[id] : undefined })
    let first = vals.findIndex((v) => v !== undefined && v !== null)
    if (first < 0) first = ls.length
    const span = Math.max(1, first)
    const row = (
      <Table.Summary.Row style={{ background: 'var(--surface2)', fontWeight: 700, ...totals.style }}>
        {off > 0 && <Table.Summary.Cell index={0} />}
        <Table.Summary.Cell index={off} colSpan={span}>{first === 0
          ? <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{totals.label}</span><span>{vals[0]}</span></div>
          : totals.label}</Table.Summary.Cell>
        {ls.slice(span).map((c, i) => <Table.Summary.Cell key={colId(c) || `c${i}`} index={off + span + i} align={c.align}>{vals[span + i]}</Table.Summary.Cell>)}
      </Table.Summary.Row>
    )
    return totals.fixed ? <Table.Summary fixed>{row}</Table.Summary> : row
  }

  return <Table<T> {...rest} columns={finalCols} summary={sum as any} />
}
