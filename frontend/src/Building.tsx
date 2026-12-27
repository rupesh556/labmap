import { ArrowLeft, ImageUp, Move, Pause, Play, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent } from 'react'
import { api, planUrl } from './api'
import { buildGraph, mbit, waiting, type Edge, type Graph, type Node } from './graph'
import { createHologram, type Hologram, type Under, type View } from './hologram'
import { KindIcon } from './icons'
import { wayOut } from './landscape'
import { isPlaceable, KINDS, placeOn, removeFloor, uid, type Device, type Floor, type Lab } from './model'
import { useStore } from './store'
import type { Sync } from './api'

const COLORS = ['#4cc9f0', '#ffd166', '#b388ff', '#06d6a0', '#ff8c42', '#f72585', '#8ac926', '#5e8bff']
const LONG = 16
const sizeOf = (f: Floor): [number, number] => (f.ratio >= 1 ? [LONG, LONG / f.ratio] : [LONG * f.ratio, LONG])
const floorName = (n: number) => (n === 0 ? 'Ground floor' : `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'} floor`)
const tiny = (d: Device) => (d.kind === 'router' ? [1.7, 0.5, 0.9] : d.kind === 'ap' ? [1, 0.2, 1] : [1.7, 0.4, 0.9])

/** The floors one above the other with what stands on them, and the cables between. */
function buildBuilding(lab: Lab, syncs: Record<string, Sync>): Graph {
  const nodes = new Map<string, Node>()
  const plain = { ports: [], x: 0, z: 0 }
  let y = 0
  for (const f of lab.floors) {
    const [w, d] = sizeOf(f)
    const at = lab.floors.indexOf(f)
    nodes.set(`floor ${f.id}`, { ...plain, id: `floor ${f.id}`, name: f.name, kind: 'other', y, w, h: 0.14, d, land: true, color: COLORS[at % COLORS.length], plan: f.plan ? planUrl(f.plan) : undefined })
    for (const x of lab.devices) if (x.floor === f.id && isPlaceable(x)) {
      const [dw, dh, dd] = tiny(x)
      nodes.set(x.id, { ...plain, id: x.id, name: x.name, kind: x.kind, device: x, x: (x.fx - 0.5) * (w - dw), y: y + 0.12 + dh / 2, z: (x.fy - 0.5) * (d - dd), w: dw, h: dh, d: dd })
    }
    y += Math.max(3.6, d * 0.62)
  }
  const real = buildGraph(lab, syncs)
  const net = lab.devices.find((d) => d.kind === 'internet' && real.edges.some((e) => [e.a.node, e.b.node].includes(d.id) && [e.a.node, e.b.node].some((n) => nodes.has(n))))
  if (net) nodes.set(net.id, { ...plain, id: net.id, name: net.name, kind: 'internet', device: net, y, w: 1.8, h: 1.8, d: 1.8 })
  const edges = new Map<string, Edge>()
  const sum = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b)
  for (const e of real.edges) {
    const [a, b] = [e.a.node, e.b.node]
    if (!nodes.has(a) || !nodes.has(b)) continue
    const old = edges.get(`${a} ${b}`) ?? edges.get(`${b} ${a}`)
    if (!old) edges.set(`${a} ${b}`, { id: `${a} ${b}`, a: { node: a, port: null }, b: { node: b, port: null }, there: e.there, back: e.back, guess: e.guess })
    else {
      const [there, back] = old.a.node === a ? [e.there, e.back] : [e.back, e.there]
      Object.assign(old, { there: sum(old.there, there), back: sum(old.back, back), guess: old.guess && e.guess })
    }
  }
  return { nodes, edges: [...edges.values()], loose: 0, over: true }
}

const count = (n: number) => `${n} ${n === 1 ? 'device' : 'devices'}`

export function BuildingView({ tabs }: { tabs: React.ReactNode }) {
  const lab = useStore((s) => s.lab)
  const [edited, setEdited] = useState<string | null>(null)
  const floor = lab.floors.find((f) => f.id === edited)
  if (!lab.floors.length) return <main className="page"><h1>Building</h1>{tabs}<NewBuilding /></main>
  return floor ? <FloorEditor key={floor.id} floor={floor} onClose={() => setEdited(null)} /> : <Floors tabs={tabs} onEdit={setEdited} />
}

function NewBuilding() {
  const [n, setN] = useState('3')
  function make(e: FormEvent) {
    e.preventDefault()
    const many = Math.max(1, Math.min(60, Number(n) || 1))
    useStore.getState().change((l) => { l.floors = Array.from({ length: many }, (_, i) => ({ id: uid(), name: floorName(i), plan: null, ratio: 1.6 })) })
  }
  return (
    <form className="survey" onSubmit={make}>
      <label className="field"><span>How many floors does your building have, with the ground floor?</span>
        <input type="number" min={1} max={60} required value={n} onChange={(e) => setN(e.target.value)} />
      </label>
      <button className="primary">Make the building</button>
      <p className="hint">Then add the map of each floor, and put your switches, firewalls and access points where they really stand. Names and floors can be changed at any time.</p>
    </form>
  )
}

function FloorSelect({ d, label = `Floor of ${d.name}` }: { d: Device; label?: string }) {
  const { lab, change } = useStore()
  return (
    <select aria-label={label} value={d.floor ?? ''} onChange={(e) => change((l) => placeOn(l, d.id, e.target.value || null))}>
      <option value="">Not placed</option>
      {[...lab.floors].reverse().map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
    </select>
  )
}

function Floors({ tabs, onEdit }: { tabs: React.ReactNode; onEdit: (id: string) => void }) {
  const { lab, syncs, pairs, change, find } = useStore()
  const readings = JSON.stringify(Object.entries(syncs).map(([id, s]) => [id, s.up, s.traffic]))
  const graph = useMemo(() => buildBuilding(lab, syncs), [lab, readings]) // eslint-disable-line react-hooks/exhaustive-deps
  const [chosen, setChosen] = useState<string | null>(null)
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [tip, setTip] = useState<{ on: Under; x: number; y: number } | null>(null)
  const [broken, setBroken] = useState(false)
  const floor = lab.floors.find((f) => `floor ${f.id}` === chosen)
  const device = lab.devices.find((d) => d.id === chosen)
  const idle = waiting(lab, pairs, null)
  const loose = lab.devices.filter((d) => isPlaceable(d) && !d.floor)
  const on = (f: Floor) => lab.devices.filter((d) => d.floor === f.id && isPlaceable(d))
  const nameOf = (id: string) => graph.nodes.get(id)?.name ?? ''

  const host = useRef<HTMLDivElement>(null)
  const hologram = useRef<Hologram | null>(null)
  const seen = useRef<View>(undefined)
  const floors = useRef(lab.floors.length)
  useEffect(() => {
    try {
      // With another number of floors, begin where everything fits
      const from = floors.current === lab.floors.length ? seen.current : undefined
      floors.current = lab.floors.length
      hologram.current = createHologram(host.current!, graph, { pick: (id) => setChosen((c) => (c === id ? null : id)), hover: (on, x, y) => setTip(on && { on, x, y }) }, true, from)
      setBroken(false)
    } catch {
      setBroken(true)
    }
    return () => { seen.current = hologram.current?.view(); hologram.current?.stop(); hologram.current = null; setTip(null) }
  }, [graph]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => hologram.current?.run(playing), [playing, graph])
  useEffect(() => {
    const ends = [...graph.nodes.values()].filter((n) => (n.kind === 'switch' || n.kind === 'ap') && !idle.has(n.id))
    const runs = ends.map((n, i) => ({ hops: wayOut({ graph }, n.id, idle), color: COLORS[i % COLORS.length], n: 1 })).filter((r) => r.hops.length)
    const shown = floor ? new Set([chosen!, ...on(floor).map((d) => d.id)]) : null
    hologram.current?.show({
      path: [], pathColor: '', focus: device?.id ?? null, waiting: idle, down: new Set(), runs, shown,
      only: device ? new Set(graph.edges.filter((e) => [e.a.node, e.b.node].includes(device.id)).map((e) => e.id)) : null,
      color: () => '#7fd4ff',
      note: (n) => (idle.has(n.id) ? 'Standby' : n.id === chosen && n.device ? n.device.ip : ''),
    })
  }, [graph, chosen, JSON.stringify(pairs)]) // eslint-disable-line react-hooks/exhaustive-deps

  const add = (top: boolean) => change((l) => {
    let n = 1
    const name = (i: number) => (top ? floorName(i) : i === 1 ? 'Basement' : `Basement ${i}`)
    while (l.floors.some((f) => f.name === name(n))) n++
    l.floors[top ? 'push' : 'unshift']({ id: uid(), name: name(n), plan: null, ratio: l.floors.at(top ? -1 : 0)?.ratio ?? 1.6 })
  })

  return (
    <div className="flow">
      <main className="holo world building" aria-label="The building in 3D. Its floors are also listed beside it.">
        <div ref={host} className="holo-stage" />
        {tabs}
        {broken && <p className="holo-broken">This browser can't show 3D graphics. The floors are still listed here.</p>}
        {tip && (
          <div className="holo-tip" style={{ transform: `translate(${tip.x}px, ${tip.y}px)` }}>
            {tip.on.edge ? <><b>{nameOf(tip.on.edge.a.node)} – {nameOf(tip.on.edge.b.node)}</b>
                {tip.on.edge.there !== null && <span>Down {mbit(tip.on.edge.there)}, up {mbit(tip.on.edge.back)}</span>}</>
                : tip.on.node && <><b>{nameOf(tip.on.node)}</b><span>{graph.nodes.get(tip.on.node)?.device?.ip}</span></>}
          </div>
        )}
        <p className="holo-hint">Drag to turn, scroll to zoom, click a floor or a device</p>
        <div className="holo-tools">
          <button onClick={() => setPlaying(!playing)}>{playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />} {playing ? 'Pause' : 'Play'}</button>
          <button onClick={() => hologram.current?.reset()}><RotateCcw size={14} aria-hidden /> Reset view</button>
        </div>
      </main>
      <aside className="panel" aria-label="The building">
        <h2>Building</h2>
        {device && (
          <section>
            <h3>{device.name}</h3>
            <p className="hint">{[KINDS[device.kind].label, device.ip].filter(Boolean).join(', ')}</p>
            {isPlaceable(device) && <label className="field"><span>Floor</span><FloorSelect d={device} label="Floor" /></label>}
            <button onClick={() => find(device.id)}>Open details</button>
          </section>
        )}
        <ul className="floors">
          {[...lab.floors].reverse().map((f) => (
            <li key={f.id} className={f === floor ? 'on' : ''}>
              <button className="line" aria-expanded={f === floor} onClick={() => setChosen(f === floor ? null : `floor ${f.id}`)}>
                <i className="swatch" style={{ background: COLORS[lab.floors.indexOf(f) % COLORS.length] }} /> <b>{f.name}</b> <span>{on(f).length ? count(on(f).length) : ''}</span>
              </button>
              <button className="icon" aria-label={`Arrange ${f.name}`} title="Add its map and move devices" onClick={() => onEdit(f.id)}><Move size={15} /></button>
              {f === floor && (
                <ul>
                  {on(f).map((d) => <li key={d.id}><button className="line" onClick={() => setChosen(d.id)}><KindIcon kind={d.kind} size={15} /> <b>{d.name}</b> <span>{d.ip}</span></button></li>)}
                  <li><button onClick={() => onEdit(f.id)}><Move size={14} aria-hidden /> Add its map and move devices</button></li>
                </ul>
              )}
            </li>
          ))}
        </ul>
        <div className="row">
          <button onClick={() => add(true)}><Plus size={14} aria-hidden /> Floor on top</button>
          <button onClick={() => add(false)}><Plus size={14} aria-hidden /> Floor below</button>
        </div>
        {loose.length > 0 && (
          <section>
            <h3>Not placed yet <small>{loose.length}</small></h3>
            <p className="hint">Choose the floor each one stands on.</p>
            <ul className="placing">{loose.map((d) => <li key={d.id}><KindIcon kind={d.kind} size={15} /> <span>{d.name}</span> <FloorSelect d={d} /></li>)}</ul>
          </section>
        )}
        {!loose.length && !graph.nodes.size && <p className="hint">Add switches under Inventory first.</p>}
      </aside>
    </div>
  )
}

/** Any picture as a JPEG that isn't larger than a screen needs. */
async function shrink(file: File): Promise<{ image: Blob; ratio: number }> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const [w, h] = [img.naturalWidth || 1600, img.naturalHeight || 1000]
    const f = Math.min(1, 2000 / Math.max(w, h))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w * f))
    c.height = Math.max(1, Math.round(h * f))
    const g = c.getContext('2d')!
    g.fillStyle = '#fff'
    g.fillRect(0, 0, c.width, c.height)
    g.drawImage(img, 0, 0, c.width, c.height)
    const image = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.85))
    if (!image) throw new Error()
    return { image, ratio: Math.max(0.25, Math.min(4, w / h)) }
  } finally {
    URL.revokeObjectURL(url)
  }
}

const clamp = (v: number) => Math.max(0, Math.min(1, v))

/** One floor seen from above: its map, and the devices to move about on it. */
function FloorEditor({ floor, onClose }: { floor: Floor; onClose: () => void }) {
  const { lab, change, notify } = useStore()
  const [name, setName] = useState(floor.name)
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => setName(floor.name), [floor.name])
  const edit = (f: (x: Floor) => void) => change((l) => f(l.floors.find((x) => x.id === floor.id)!))
  const here = lab.devices.filter((d) => d.floor === floor.id && isPlaceable(d))
  const others = lab.devices.filter((d) => d.floor !== floor.id && isPlaceable(d)).sort((a, b) => Number(!!a.floor) - Number(!!b.floor))
  const rename = () => { const v = name.trim(); if (v && v !== floor.name) edit((x) => { x.name = v }); else setName(floor.name) }

  async function upload(f: File | undefined) {
    if (!f) return
    setBusy(true)
    try {
      const { image, ratio } = await shrink(f).catch(() => { throw new Error('That file isn’t a picture. Use a photo, a screenshot, PNG or JPG') })
      const { id } = await api.addPlan(image)
      edit((x) => { x.plan = id; x.ratio = ratio })
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const spot = (e: PointerEvent) => { const r = sheet.current!.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) } }
  const put = (id: string, x: number, y: number) => change((l) => { Object.assign(l.devices.find((d) => d.id === id)!, { fx: clamp(x), fy: clamp(y) }) })

  return (
    <div className="flow">
      <main className="plan-stage">
        <div className="page-head">
          <button onClick={onClose}><ArrowLeft size={15} aria-hidden /> Back to the building</button>
          <p className="hint">{here.length ? 'Drag each device to where it stands' : 'Add the devices of this floor from the list'}</p>
        </div>
        <div className="plan-fit" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void upload(e.dataTransfer.files[0]) }}>
          <div className={`plan ${floor.plan ? 'mapped' : ''}`} ref={sheet} style={{ aspectRatio: floor.ratio, '--ratio': floor.ratio, backgroundImage: floor.plan ? `url(${planUrl(floor.plan)})` : undefined } as React.CSSProperties}>
            {here.map((d) => {
              const at = drag?.id === d.id ? drag : { x: d.fx, y: d.fy }
              return (
                <button key={d.id} className={`plan-device ${d.kind}`} style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }} title="Drag, or move with the arrow keys"
                  onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag({ id: d.id, x: d.fx, y: d.fy }) }}
                  onPointerMove={(e) => { if (drag?.id === d.id) setDrag({ id: d.id, ...spot(e) }) }}
                  onPointerUp={() => { if (drag && (drag.x !== d.fx || drag.y !== d.fy)) put(d.id, drag.x, drag.y); setDrag(null) }}
                  onPointerCancel={() => setDrag(null)}
                  onKeyDown={(e) => {
                    const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key]
                    if (step) { e.preventDefault(); put(d.id, d.fx + step[0] * 0.02, d.fy + step[1] * 0.02) }
                  }}>
                  <KindIcon kind={d.kind} size={18} /> <span>{d.name}</span>
                </button>
              )
            })}
          </div>
        </div>
      </main>
      <aside className="panel" aria-label="This floor">
        <label className="field"><span>Name of this floor</span>
          <input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === 'Enter') rename() }} />
        </label>
        <button className={floor.plan ? '' : 'primary'} disabled={busy} onClick={() => file.current!.click()}><ImageUp size={15} aria-hidden /> {busy ? 'Adding…' : floor.plan ? 'Change the floor map' : 'Add the floor map'}</button>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} />
        {floor.plan ? <button onClick={() => edit((x) => { x.plan = null })}>Remove the map</button>
          : <p className="hint">A picture of the floor, such as a screenshot of the drawing or a photo of the fire escape plan.</p>}
        <section>
          <h3>On this floor <small>{here.length}</small></h3>
          {!here.length && <p className="hint">Nothing yet.</p>}
          <ul className="placing">{here.map((d) => <li key={d.id}><KindIcon kind={d.kind} size={15} /> <span>{d.name}</span> <button className="icon" aria-label={`Take ${d.name} off this floor`} title="Take off this floor" onClick={() => change((l) => placeOn(l, d.id, null))}><X size={14} /></button></li>)}</ul>
        </section>
        {others.length > 0 && (
          <section>
            <h3>Add to this floor</h3>
            <ul className="placing">{others.map((d) => (
              <li key={d.id}><button className="line" onClick={() => change((l) => placeOn(l, d.id, floor.id))}><Plus size={14} aria-hidden /> <b>{d.name}</b> <span>{lab.floors.find((f) => f.id === d.floor)?.name}</span></button></li>
            ))}</ul>
          </section>
        )}
        <button className="danger" onClick={() => { change((l) => removeFloor(l, floor.id)); onClose(); notify('Floor deleted. Undo brings it back.') }}><Trash2 size={15} aria-hidden /> Delete this floor</button>
      </aside>
    </div>
  )
}
