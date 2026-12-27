import dagre from '@dagrejs/dagre'
import {
  Background, BaseEdge, ConnectionMode, Controls, EdgeLabelRenderer, getNodesBounds, getSmoothStepPath, getViewportForBounds,
  Handle, Position, ReactFlow, useInternalNode, useNodesInitialized, useNodesState, useReactFlow, useUpdateNodeInternals,
  type Connection, type Edge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react'
import { toPng } from 'html-to-image'
import { Download, FileDown, FileUp, LayoutGrid, Network, Plus, X } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { JackShape, KindIcon } from './icons'
import { findPort, KIND_LIST, KINDS, linkRefusal, netLabel, networkOf, newDevice, normalize, pairOf, toldLinks, speedLabel, typeLabel, uid, type Device, type Kind, type Lab, type Port } from './model'
import { peerOf, portColor, portRows, PortText } from './Ports'
import { useStore } from './store'
import { StructureButton } from './Structure'
import { TypeDialog } from './Types'

type DeviceNodeType = Node<{ device: Device }, 'device'>
type CableType = Edge<{ color: string; width: number; wifi: boolean; told?: boolean; trunk: boolean; label: string; lacp: boolean; lane: number; faded: boolean; ends: [string, string] | null }, 'cable'>

const NEUTRAL = 'var(--neutral)'
const TRUNK = 'var(--trunk)'
/** Height of the name tab above a card, as in style.css, and how wide each card's tab is: cables end at the edge that is really there. */
const TAB = 30
const tabWidths = new Map<string, number>()
const TypeName = ({ d }: { d: Device }) => useStore((s) => typeLabel(s.lab, d))
const PALETTE = KIND_LIST.filter((k) => k !== 'vm' && k !== 'container')

export function StatusDot({ id }: { id: string }) {
  const s = useStore((st) => st.statuses[id])
  if (!s) return null
  const text = s.up ? `Online, ${s.ms} ms` : 'Offline'
  return <i className={`dot ${s.up ? 'up' : 'down'}`} title={text} role="img" aria-label={text} />
}

/** Whether this device of a failover pair works or waits. */
export function Role({ id }: { id: string }) {
  const pair = useStore((s) => pairOf(s.lab, id))
  const state = useStore((s) => (pair ? s.pairs[pair.id] : undefined))
  if (!pair || !state?.active) return null
  const active = state.active === id
  return <em className={`role ${active ? 'active' : ''} ${active && id === pair.standby ? 'takeover' : ''}`} title={state.reason}>{active ? 'Active' : 'Standby'}</em>
}

const inNetwork = (p: Port, id: string) => p.untagged === id || p.tagged.includes(id)

function Jack({ port, device, lab }: { port: Port; device: Device; lab: Lab }) {
  const lit = useStore((s) => s.lit)
  const peer = peerOf(lab, device, port)
  const names = [port.untagged, ...port.tagged].map((id) => lab.networks.find((n) => n.id === id)?.name).filter(Boolean)
  const title = [port.name, port.type === 'wifi' ? 'Wi-Fi' : speedLabel(port.speed), port.mode, port.uplink && 'uplink', names.join(', '), peer && `connected to ${peer.device.name} port ${peer.port.name}`].filter(Boolean).join(' · ')
  return (
    <div className={`port ${peer ? 'used' : ''} ${lit && !inNetwork(port, lit) ? 'faded' : ''}`} title={title} style={{ '--jack': portColor(lab, port) } as React.CSSProperties}>
      <Handle id={port.id} type="source" position={Position.Bottom} className="jack"><JackShape type={port.type} /></Handle>
      <PortText port={port} peer={peer?.device.name} lab={lab} />
    </div>
  )
}

function Guests({ of, lab }: { of: string; lab: Lab }) {
  const { select, selected } = useStore()
  const guests = lab.devices.filter((d) => d.parent === of)
  if (!guests.length) return null
  return (
    <ul className="guests">
      {guests.map((g) => (
        <li key={g.id}>
          <button className={`guest nodrag ${selected?.id === g.id ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); select({ type: 'device', id: g.id }) }}>
            <KindIcon kind={g.kind} size={14} /> <span>{g.name}</span>
          </button>
          <Guests of={g.id} lab={lab} />
        </li>
      ))}
    </ul>
  )
}

const DeviceNode = memo(function DeviceNode({ id, data }: NodeProps<DeviceNodeType>) {
  const lab = useStore((s) => s.lab)
  const selected = useStore((s) => s.selected?.id === id)
  const { device } = data
  const net = networkOf(lab, device)
  const refresh = useUpdateNodeInternals()
  const portIds = device.ports.map((p) => p.id + p.name + p.type).join()
  const { copper, sfp, two } = portRows(device)
  const wifi = device.ports.filter((p) => p.type === 'wifi')
  const jacks = (ports: Port[]) => ports.map((p) => <Jack key={p.id} port={p} device={device} lab={lab} />)
  const measured = useRef(portIds)
  const tab = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { tabWidths.set(id, tab.current!.offsetWidth) })
  useEffect(() => {
    // Not on mount: that would make the first fitView see only the first card
    if (measured.current === portIds) return
    measured.current = portIds
    refresh(id)
  }, [id, portIds, refresh])

  return (
    <div className={`device ${selected ? 'on' : ''}`} style={{ '--net': (device.kind !== 'switch' && net?.color) || 'var(--edge)' } as React.CSSProperties}>
      <div className="device-tab" ref={tab}><b>{device.name}</b><small><TypeName d={device} /></small><Role id={id} /></div>
      <div className="device-body">
        {/* For what is plugged in on a port nobody knows */}
        <Handle id="any" type="source" position={Position.Bottom} isConnectable={false} className="any" />
        <div className={`device-main ${copper.length > 24 ? 'stacked' : ''}`}>
          <div className="device-info">
            <span className="device-art"><KindIcon kind={device.kind} size={24} /></span>
            {(device.model || device.ip) && <div>{device.model && <b>{device.model}</b>}{device.ip && <code style={{ '--net': net?.color ?? 'var(--neutral)' } as React.CSSProperties}>{device.ip}</code>}</div>}
          </div>
          {device.ports.length > 0 && (
            <div className="ports">
              {copper.length > 0 && <div className={two ? 'two-rows' : 'one-row'}>{jacks(copper)}</div>}
              {sfp.length > 0 && <div className={two && sfp.length > 1 ? 'two-rows' : 'one-row'}>{jacks(sfp)}</div>}
              {wifi.length > 0 && <div className="one-row">{jacks(wifi)}</div>}
            </div>
          )}
        </div>
        <Guests of={id} lab={lab} />
      </div>
    </div>
  )
})

/** Leaves each card at the edge that faces the other one, straight above or below the jack. */
function Cable({ id, source, target, sourceX, targetX, data }: EdgeProps<CableType>) {
  const a = useInternalNode(source)
  const b = useInternalNode(target)
  const selected = useStore((s) => s.selected?.id === id)
  if (!a || !b || !data) return null
  const box = (n: typeof a, x: number) => ({ top: n.internals.positionAbsolute.y + (x > n.internals.positionAbsolute.x + (tabWidths.get(n.id) ?? 0) + 24 ? TAB : 0), bottom: n.internals.positionAbsolute.y + (n.measured.height ?? 0) })
  const [A, B] = [box(a, sourceX), box(b, targetX)]
  const aAbove = A.bottom + 24 < B.top
  const bAbove = B.bottom + 24 < A.top
  const sourcePosition = bAbove ? Position.Top : Position.Bottom
  const targetPosition = aAbove ? Position.Top : Position.Bottom
  const sourceY = bAbove ? A.top : A.bottom
  const targetY = aAbove ? B.top : B.bottom
  const between = aAbove || bAbove
  const gap = Math.abs(targetY - sourceY)
  const shift = Math.max(-gap / 2 + 10, Math.min(gap / 2 - 10, (data.lane - 3) * 7))
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 8,
    ...(between ? { centerY: (sourceY + targetY) / 2 + shift, offset: 8 } : { offset: 16 + data.lane * 7 }),
  })
  const width = data.width + (selected ? 1.5 : 0)
  const end = (x: number, y: number, side: Position, name: string) => (
    <span className="cable-end" style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y + (side === Position.Top ? -13 : 13)}px)` }}>{name}</span>
  )
  return (
    <g opacity={data.faded ? 0.16 : 1}>
      {data.ends && !data.faded && (
        <EdgeLabelRenderer>
          {end(sourceX, sourceY, sourcePosition, data.ends[0])}
          {end(targetX, targetY, targetPosition, data.ends[1])}
        </EdgeLabelRenderer>
      )}
      {selected && <path d={path} fill="none" style={{ stroke: 'var(--accent)' }} strokeOpacity={0.35} strokeWidth={width + 8} />}
      <BaseEdge path={path} interactionWidth={18} style={{ stroke: data.color, strokeWidth: width, strokeDasharray: data.told ? '7 7' : data.wifi ? '2 7' : undefined, strokeLinecap: 'round' }} />
      {data.trunk && <path d={path} fill="none" style={{ stroke: 'var(--bg)' }} strokeWidth={width / 3} pointerEvents="none" />}
      {(data.label || data.lacp) && !data.faded && (
        <EdgeLabelRenderer>
          <span className="cable-label" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>{[data.lacp && 'LACP', data.label].filter(Boolean).join(' · ')}</span>
        </EdgeLabelRenderer>
      )}
    </g>
  )
}

const nodeTypes = { device: DeviceNode }
const edgeTypes = { cable: Cable }

/** Keeps what React Flow measured on the old nodes, so cards don't flicker on a change. */
function toNodes(lab: Lab, old: DeviceNodeType[]): DeviceNodeType[] {
  return lab.devices.filter((d) => !d.parent).map((d) => ({
    ...old.find((n) => n.id === d.id), id: d.id, type: 'device', position: { x: d.x, y: d.y }, data: { device: d },
  }))
}

/** `at` is the device or cable being pointed at: its cables stand out and name their ports. */
function toEdges(lab: Lab, at: string | undefined, lit: string | null): CableType[] {
  const touches = (l: Lab['links'][number]) => at === l.id || at === l.a.device || at === l.b.device
  const some = lab.links.some(touches)
  const isSwitch = (id: string) => lab.devices.find((d) => d.id === id)!.kind === 'switch'
  const told = toldLinks(lab).map(({ low, up }, i): CableType => ({
    id: `told ${up} ${low}`, type: 'cable' as const, source: up, sourceHandle: 'any', target: low, targetHandle: 'any', selectable: false,
    data: { color: NEUTRAL, wifi: false, told: true, trunk: false, lane: i % 7, label: '', lacp: false, faded: !!lit || (some && at !== low && at !== up), ends: null, width: 2 },
  }))
  return [...told, ...lab.links.map((l): CableType => {
    const a = findPort(lab, l.a)!
    const b = findPort(lab, l.b)!
    const wifi = a.type === 'wifi'
    const speed = Math.min(a.speed, b.speed)
    const net = lab.networks.find((n) => n.id === (a.untagged ?? b.untagged))
    const trunk = !wifi && (a.mode === 'trunk' || b.mode === 'trunk')
    const lane = lab.devices.find((d) => d.id === l.a.device)!.ports.indexOf(a) % 7
    return {
      id: l.id, type: 'cable', source: l.a.device, sourceHandle: l.a.port, target: l.b.device, targetHandle: l.b.port,
      data: {
        color: trunk ? TRUNK : net?.color ?? NEUTRAL, wifi, trunk, lane, label: l.label, lacp: l.lacp,
        faded: lit ? !inNetwork(a, lit) && !inNetwork(b, lit) : some && !touches(l),
        // Which port of which switch: always worth reading
        ends: !wifi && (touches(l) || (isSwitch(l.a.device) && isSwitch(l.b.device))) ? [a.name, b.name] : null,
        width: wifi ? 2.5 : (trunk ? 2.5 : 0) + (speed >= 10000 ? 5 : speed >= 2500 ? 3.5 : 2),
      },
    }
  })]
}

function download(url: string, name: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
}

export function Diagram() {
  const lab = useStore((s) => s.lab)
  const { change, select, notify } = useStore.getState()
  const flow = useReactFlow<DeviceNodeType, CableType>()
  const [nodes, setNodes, onNodesChange] = useNodesState<DeviceNodeType>(toNodes(lab, []))
  const canvas = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setNodes((old) => toNodes(lab, old))
  }, [lab, setNodes])
  const [hover, setHover] = useState<string>()
  const [making, setMaking] = useState(false)
  const selectedId = useStore((s) => s.selected?.id)
  const lit = useStore((s) => s.lit)
  const goal = useStore((s) => s.goal)
  const theme = useStore((s) => s.theme)
  const ready = useNodesInitialized()
  const litNet = lab.networks.find((n) => n.id === lit)
  const edges = useMemo(() => toEdges(lab, hover ?? selectedId, lit), [lab, hover, selectedId, lit])
  useEffect(() => {
    if (!goal || !ready) return
    // After the first fitView, which would undo it
    const t = setTimeout(() => {
      const n = flow.getInternalNode(goal.id)
      if (n) void flow.setCenter(n.position.x + (n.measured.width ?? 0) / 2, n.position.y + (n.measured.height ?? 0) / 2, { zoom: Math.min(1, (canvas.current!.clientWidth * 0.94) / (n.measured.width || 1)), duration: 400 })
      useStore.setState({ goal: null })
    }, 80)
    return () => clearTimeout(t)
  }, [goal, flow, ready])

  function add(what: string, at?: { x: number; y: number }) {
    const r = canvas.current!.getBoundingClientRect()
    const p = flow.screenToFlowPosition(at ?? { x: r.x + r.width / 2, y: r.y + r.height / 2 })
    // Clicking twice shouldn't stack two cards exactly on top of each other
    while (!at && lab.devices.some((d) => !d.parent && Math.abs(d.x - p.x) < 30 && Math.abs(d.y - p.y) < 30)) { p.x += 40; p.y += 40 }
    const own = lab.types.find((t) => t.id === what)
    const device = newDevice(own?.kind ?? (what as Kind), { ...(own && { type: own.id, name: own.name }), x: Math.round(p.x), y: Math.round(p.y) })
    change((l) => { l.devices.push(device) })
    select({ type: 'device', id: device.id })
  }

  function connect(c: Connection) {
    if (!c.sourceHandle || !c.targetHandle) return
    const a = { device: c.source, port: c.sourceHandle }
    const b = { device: c.target, port: c.targetHandle }
    const no = linkRefusal(useStore.getState().lab, a, b)
    if (no) return notify(no)
    const id = uid()
    change((l) => { l.links.push({ id, a, b, label: '', lacp: false, auto: false }) })
    select({ type: 'link', id })
  }

  function moved(_: unknown, __: unknown, dragged: DeviceNodeType[]) {
    const at = new Map(dragged.map((n) => [n.id, n.position]))
    if (!lab.devices.some((d) => { const p = at.get(d.id); return p && (p.x !== d.x || p.y !== d.y) })) return
    change((l) => { for (const d of l.devices) Object.assign(d, at.get(d.id)) })
  }

  function arrange() {
    const g = new dagre.graphlib.Graph().setGraph({ rankdir: 'TB', ranksep: 90, nodesep: 40 }).setDefaultEdgeLabel(() => ({}))
    const rank = (id: string) => KIND_LIST.indexOf(lab.devices.find((d) => d.id === id)!.kind)
    for (const n of nodes) g.setNode(n.id, { width: n.measured?.width ?? 220, height: n.measured?.height ?? 120 })
    for (const l of lab.links) {
      const [top, low] = rank(l.a.device) <= rank(l.b.device) ? [l.a, l.b] : [l.b, l.a]
      g.setEdge(top.device, low.device)
    }
    for (const { low, up } of toldLinks(lab)) g.setEdge(up, low)
    dagre.layout(g)
    change((l) => {
      for (const d of l.devices) {
        const p = d.parent ? undefined : g.node(d.id)
        if (p) Object.assign(d, { x: Math.round(p.x - p.width / 2), y: Math.round(p.y - p.height / 2) })
      }
    })
    setTimeout(() => void flow.fitView({ padding: 0.15, maxZoom: 1.1, duration: 300 }), 60)
  }

  async function exportPng() {
    if (!nodes.length) return notify('There is nothing to export yet')
    const bounds = getNodesBounds(flow.getNodes())
    const pad = 60
    const width = Math.ceil(bounds.width + pad * 2)
    const height = Math.ceil(bounds.height + pad * 2)
    const v = getViewportForBounds(bounds, width, height, 1, 1, 0)
    try {
      const url = await toPng(canvas.current!.querySelector<HTMLElement>('.react-flow__viewport')!, {
        backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--bg'), width, height, pixelRatio: Math.min(2, 8000 / Math.max(width, height)), skipFonts: true,
        style: { width: `${width}px`, height: `${height}px`, transform: `translate(${v.x}px, ${v.y}px) scale(1)` },
      })
      download(url, 'labmap.png')
    } catch {
      notify("The picture couldn't be made")
    }
  }

  function exportJson() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(lab, null, 2)], { type: 'application/json' }))
    download(url, 'labmap.json')
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  async function importJson(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      const doc = JSON.parse(await f.text()) as Lab
      if (![doc.networks, doc.devices, doc.links].every(Array.isArray)) throw new Error()
      const ends = doc.links.flatMap((l) => [l.a, l.b])
      if (!doc.devices.every((d) => d.id && d.kind in KINDS && Array.isArray(d.ports) && d.ports.every((p) => Array.isArray(p.tagged)) && Array.isArray(d.services) && d.check)
        || !ends.every((x) => findPort(doc, x))) throw new Error()
      change((l) => { Object.assign(l, normalize(doc)) })
      notify('Backup opened. Undo brings your previous lab back.')
      setTimeout(() => void flow.fitView({ padding: 0.15, maxZoom: 1.1 }), 60)
    } catch {
      notify("That file isn't a LabMap backup")
    }
  }

  function drop(e: DragEvent) {
    const kind = e.dataTransfer.getData('application/labmap-kind') as Kind
    if (!(kind in KINDS) && !lab.types.some((t) => t.id === kind)) return
    e.preventDefault()
    add(kind, { x: e.clientX, y: e.clientY })
  }

  return (
    <>
      <aside className="palette" aria-label="Add a device">
        <h2>Add</h2>
        {PALETTE.map((k) => (
          <button key={k} draggable onDragStart={(e) => e.dataTransfer.setData('application/labmap-kind', k)} onClick={() => add(k)}>
            <KindIcon kind={k} /> <span>{KINDS[k].label}</span>
          </button>
        ))}
        {lab.types.map((t) => (
          <button key={t.id} title={t.name} draggable onDragStart={(e) => e.dataTransfer.setData('application/labmap-kind', t.id)} onClick={() => add(t.id)}>
            <KindIcon kind={t.kind} /> <span>{t.name}</span>
          </button>
        ))}
        <button title="Create a type" onClick={() => setMaking(true)}><Plus size={18} aria-hidden /> <span>Create a type</span></button>
        {making && <TypeDialog onClose={() => setMaking(false)} />}
        <p>Click or drag onto the diagram. Drag from one port to another to connect them. Point at a device to see its cables.</p>
      </aside>
      <div className="canvas" ref={canvas} onDrop={drop} onDragOver={(e) => e.preventDefault()}>
        <div className="canvas-tools">
          <button onClick={arrange} disabled={!nodes.length}><LayoutGrid size={15} aria-hidden /> Arrange</button>
          <StructureButton><Network size={15} aria-hidden /> Structure</StructureButton>
          <button onClick={() => void exportPng()}><Download size={15} aria-hidden /> Export PNG</button>
          <button onClick={exportJson}><FileDown size={15} aria-hidden /> Save backup</button>
          <button onClick={() => file.current!.click()}><FileUp size={15} aria-hidden /> Open backup</button>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => void importJson(e)} />
          {litNet && <button className="only" onClick={() => useStore.setState({ lit: null })}><i className="swatch" style={{ background: litNet.color }} /> Only {netLabel(litNet)} <X size={14} aria-label="Show everything" /></button>}
        </div>
        {!lab.devices.length && (
          <div className="empty">
            <h2>Start your map</h2>
            <p>Add your router and switch from the left, or let LabMap find what is on your network.</p>
            <button className="primary" onClick={() => useStore.getState().setView('discover')}>Find devices</button>
          </div>
        )}
        <ReactFlow
          nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange}
          onNodeDragStop={moved} onSelectionDragStop={(e, ns) => moved(e, null, ns)}
          onConnect={connect} connectionMode={ConnectionMode.Loose} connectionRadius={14}
          onNodeClick={(_, n) => select({ type: 'device', id: n.id })} onEdgeClick={(_, e) => !e.data?.told && select({ type: 'link', id: e.id })}
          onNodeMouseEnter={(_, n) => setHover(n.id)} onNodeMouseLeave={() => setHover(undefined)}
          onEdgeMouseEnter={(_, e) => setHover(e.id)} onEdgeMouseLeave={() => setHover(undefined)}
          onPaneClick={() => { select(null); useStore.setState({ lit: null }) }} deleteKeyCode={null} minZoom={0.15} maxZoom={2.5} fitView fitViewOptions={{ padding: 0.15, maxZoom: 1.1 }}
          colorMode={theme}>
          <Background gap={24} size={1} color="var(--line)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </>
  )
}
