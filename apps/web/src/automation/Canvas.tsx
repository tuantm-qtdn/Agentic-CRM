import { memo, useCallback, useEffect, useMemo } from 'react'
import {
  Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow,
  type Edge, type Node, type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import dagre from '@dagrejs/dagre'
import { ExclamationCircleFilled } from '@ant-design/icons'
import { NODE_COLOR, OUTPUT_COLOR, OUTPUT_LABEL, outputsOf, summarize, type Catalog, type Issue, type WfDefinition, type WfNode } from './model'

/** Trạng thái một bước trong lần chạy (tô màu ở chế độ xem lần chạy). */
export type StepState = 'completed' | 'failed' | 'running' | 'waiting' | 'skipped'
const STEP_RING: Record<StepState, string> = { completed: '#16a34a', failed: '#dc2626', running: '#2563eb', waiting: '#d97706', skipped: '#94a3b8' }

type NodeData = { node: WfNode; label: string; summary: string; issue?: string; step?: StepState; readOnly: boolean }
type FlowNode = Node<NodeData, 'wf'>

const NO_ISSUES: Issue[] = []
const NODE_W = 240
const NODE_H = 78

/** Một bước trên sơ đồ: thanh màu theo loại, tên, tóm tắt cấu hình, cổng ra theo từng ngả. */
const WfNodeView = memo(({ data, selected }: NodeProps<FlowNode>) => {
  const { node, label, summary, issue, step } = data
  const outs = outputsOf(node.type)
  const color = NODE_COLOR[node.type] ?? '#2563eb'
  const ring = step ? STEP_RING[step] : issue ? '#dc2626' : selected ? 'var(--p)' : 'var(--line)'
  return (
    <div className="wf-node" data-node-id={node.id} data-step={step} style={{ width: NODE_W, borderColor: ring, boxShadow: selected || step ? `0 0 0 2px ${ring}33` : undefined }}>
      {node.type !== 'trigger' && <Handle type="target" position={Position.Top} className="wf-handle" />}
      <div className="wf-node-bar" style={{ background: color }} />
      <div className="wf-node-body">
        <div className="wf-node-kind" style={{ color }}>{node.type === 'trigger' ? 'Khi' : label}</div>
        <div className="wf-node-title">{node.name || (node.type === 'trigger' ? summary : label)}</div>
        {node.type !== 'trigger' && <div className="wf-node-sum">{summary}</div>}
        {issue && <div className="wf-node-issue"><ExclamationCircleFilled /> {issue}</div>}
      </div>
      {outs.map((o, i) => (
        <Handle key={o} id={o} type="source" position={Position.Bottom} className="wf-handle"
          style={{ left: `${((i + 1) / (outs.length + 1)) * 100}%`, background: OUTPUT_COLOR[o] ?? '#64748b' }}>
          {OUTPUT_LABEL[o] && <span className="wf-handle-lbl" style={{ color: OUTPUT_COLOR[o] }}>{OUTPUT_LABEL[o]}</span>}
        </Handle>
      ))}
    </div>
  )
})

const nodeTypes = { wf: WfNodeView }

function toFlowNodes(def: WfDefinition, cat: Catalog | undefined, issues: Issue[], steps: Record<string, StepState> | undefined, readOnly: boolean, selectedId?: string): FlowNode[] {
  return def.nodes.map((n) => ({
    id: n.id, type: 'wf', position: n.position, selected: n.id === selectedId, deletable: !readOnly && n.type !== 'trigger',
    data: {
      node: n, readOnly, step: steps?.[n.id],
      label: cat?.nodes.find((x) => x.type === n.type)?.label ?? (n.type === 'trigger' ? 'Khi' : n.type),
      summary: summarize(n, cat),
      issue: issues.find((i) => i.nodeId === n.id)?.message,
    },
  }))
}
function toFlowEdges(def: WfDefinition, steps?: Record<string, StepState>): Edge[] {
  return def.edges.map((e) => {
    const color = OUTPUT_COLOR[e.output] ?? '#94a3b8'
    const walked = steps && steps[e.source] === 'completed' && !!steps[e.target]
    return {
      id: e.id, source: e.source, target: e.target, sourceHandle: e.output,
      style: { stroke: walked ? '#16a34a' : color, strokeWidth: walked ? 2.5 : 1.6, opacity: steps && !walked ? 0.45 : 1 },
      markerEnd: { type: MarkerType.ArrowClosed, color: walked ? '#16a34a' : color },
    }
  })
}

/** Xếp lại sơ đồ từ trên xuống bằng dagre (nút "Sắp xếp lại"). */
export function autoLayout(def: WfDefinition): WfDefinition {
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'TB', nodesep: 50, ranksep: 70 })
  g.setDefaultEdgeLabel(() => ({}))
  def.nodes.forEach((n) => g.setNode(n.id, { width: NODE_W, height: NODE_H }))
  def.edges.forEach((e) => g.setEdge(e.source, e.target))
  dagre.layout(g)
  return { ...def, nodes: def.nodes.map((n) => { const p = g.node(n.id); return p ? { ...n, position: { x: Math.round(p.x - NODE_W / 2), y: Math.round(p.y - NODE_H / 2) } } : n }) }
}

type Props = {
  def: WfDefinition
  catalog?: Catalog
  issues?: Issue[]
  /** Xem lần chạy hoặc phiên bản cũ: không kéo, không nối, không xóa */
  readOnly?: boolean
  steps?: Record<string, StepState>
  selectedId?: string
  onSelect?: (id: string | undefined) => void
  onChange?: (def: WfDefinition) => void
  height?: number | string
}

function CanvasInner({ def, catalog, issues = NO_ISSUES, readOnly = false, steps, selectedId, onSelect, onChange, height = '100%' }: Props) {
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])
  const rf = useReactFlow()
  useEffect(() => { setNodes(toFlowNodes(def, catalog, issues, steps, readOnly, selectedId)) }, [def, catalog, issues, steps, readOnly, selectedId])
  useEffect(() => { setEdges(toFlowEdges(def, steps)) }, [def, steps])
  // Lần đầu có nút thì canh giữa sơ đồ
  const count = def.nodes.length
  useEffect(() => { if (count) requestAnimationFrame(() => rf.fitView({ padding: 0.2, maxZoom: 1 })) }, [count > 0])

  const change = useCallback((d: WfDefinition) => onChange?.(d), [onChange])
  const onConnect = useCallback((c: { source: string | null; target: string | null; sourceHandle?: string | null }) => {
    if (!c.source || !c.target || c.source === c.target) return
    const output = c.sourceHandle || 'next'
    // Mỗi ngả ra chỉ nối tới một bước: nối mới thì thay nối cũ
    const rest = def.edges.filter((e) => !(e.source === c.source && e.output === output))
    change({ ...def, edges: [...rest, { id: `e_${c.source}_${output}_${c.target}`, source: c.source, target: c.target, output }] })
  }, [def, change])
  const nodeChanges = useMemo(() => readOnly ? undefined : onNodesChange, [readOnly, onNodesChange])
  const edgeChanges = useMemo(() => readOnly ? undefined : onEdgesChange, [readOnly, onEdgesChange])

  return (
    <div className="wf-canvas" style={{ height }}>
      <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes}
        onNodesChange={nodeChanges} onEdgesChange={edgeChanges}
        onConnect={readOnly ? undefined : onConnect}
        nodesDraggable={!readOnly} nodesConnectable={!readOnly} elementsSelectable
        deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
        onNodeClick={(_, n) => onSelect?.(n.id)}
        onPaneClick={() => onSelect?.(undefined)}
        onNodeDragStop={(_, _n, dragged) => {
          const moved = new Map((dragged ?? []).map((x) => [x.id, x.position]))
          if (moved.size) change({ ...def, nodes: def.nodes.map((n) => moved.has(n.id) ? { ...n, position: { x: Math.round(moved.get(n.id)!.x), y: Math.round(moved.get(n.id)!.y) } } : n) })
        }}
        onNodesDelete={(del) => {
          const ids = new Set(del.map((d) => d.id))
          change({ ...def, nodes: def.nodes.filter((n) => !ids.has(n.id) || n.type === 'trigger'), edges: def.edges.filter((e) => !ids.has(e.source) && !ids.has(e.target)) })
          if (selectedId && ids.has(selectedId)) onSelect?.(undefined)
        }}
        onEdgesDelete={(del) => { const ids = new Set(del.map((d) => d.id)); change({ ...def, edges: def.edges.filter((e) => !ids.has(e.id)) }) }}
        minZoom={0.2} maxZoom={1.5}
      >
        <Background gap={16} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable style={{ width: 150, height: 100 }} nodeColor={(n) => NODE_COLOR[(n.data as NodeData).node.type] ?? '#94a3b8'} />
      </ReactFlow>
    </div>
  )
}

/** Sơ đồ workflow kiểu kéo thả (React Flow). */
export default function Canvas(props: Props) {
  return <ReactFlowProvider><CanvasInner {...props} /></ReactFlowProvider>
}
