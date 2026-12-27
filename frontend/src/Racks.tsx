import { ArrowUp, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState, type DragEvent } from 'react'
import { StatusDot } from './Diagram'
import { KindIcon } from './icons'
import { freeUnit, rackRefusal, removeRack, uid, type Device, type Lab, type Rack } from './model'
import { portRows } from './Ports'
import { useStore } from './store'

const DRAG = 'application/labmap-device'

export function Racks() {
  const { lab, change, selected, select, notify } = useStore()
  const loose = lab.devices.filter((d) => !d.parent && !d.rack && !['internet', 'phone'].includes(d.kind))

  function place(id: string, rack: string, top: number) {
    const d = lab.devices.find((x) => x.id === id)
    if (!d) return
    // The pointer is on the device's top unit; near the bottom it moves up so that it still fits
    const u = Math.max(1, top - d.height + 1)
    const no = rackRefusal(lab, id, rack, u, d.height)
    if (no) return notify(no)
    change((l) => { Object.assign(l.devices.find((x) => x.id === id)!, { rack, u }) })
    select({ type: 'device', id })
  }
  function mount(d: Device, rack: Rack) {
    const u = freeUnit(lab, d.id, rack.id, d.height)
    if (u === null) return notify(`${rack.name} has no room for ${d.name}`)
    place(d.id, rack.id, u + d.height - 1)
  }

  return (
    <main className="page">
      <div className="page-head">
        <h1>Racks</h1>
        <button onClick={() => change((l) => { l.racks.push({ id: uid(), name: `Rack ${l.racks.length + 1}`, units: 12 }) })}><Plus size={14} aria-hidden /> Add rack</button>
      </div>
      {lab.racks.length === 0 ? <p className="hint">Add a rack, then place your switches, servers and UPS in it as they really are.</p> : (
        <div className="racks">
          {lab.racks.map((r) => <RackFrame key={r.id} rack={r} lab={lab} selected={selected?.id} onDrop={(id, u) => place(id, r.id, u)} />)}
          <section className="loose" aria-label="Not in a rack">
            <h2>Not in a rack</h2>
            {loose.length === 0 && <p className="hint">Everything is in place.</p>}
            {loose.map((d) => (
              <div key={d.id} className="loose-device" draggable onDragStart={(e) => e.dataTransfer.setData(DRAG, d.id)}>
                <button className="text name" onClick={() => select({ type: 'device', id: d.id })}><KindIcon kind={d.kind} size={16} /> {d.name}</button>
                <select aria-label={`Put ${d.name} in a rack`} value="" onChange={(e) => mount(d, lab.racks.find((r) => r.id === e.target.value)!)}>
                  <option value="">Put in…</option>
                  {lab.racks.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </div>
            ))}
            {loose.length > 0 && <p className="hint">Drag a device to its place, or pick a rack. Its unit and height are in the details.</p>}
          </section>
        </div>
      )}
    </main>
  )
}

function RackFrame({ rack, lab, selected, onDrop }: { rack: Rack; lab: Lab; selected?: string; onDrop: (id: string, u: number) => void }) {
  const { change, select, notify } = useStore.getState()
  const [over, setOver] = useState<number | null>(null)
  const [name, setName] = useState(rack.name)
  useEffect(() => setName(rack.name), [rack.name])
  const inside = lab.devices.filter((d) => d.rack === rack.id)
  const edit = (f: (r: Rack) => void) => change((l) => f(l.racks.find((r) => r.id === rack.id)!))
  const rename = () => { const v = name.trim(); if (v && v !== rack.name) edit((r) => { r.name = v }); else setName(rack.name) }
  const highest = Math.max(0, ...inside.map((d) => d.u + d.height - 1))
  const target = (u: number) => ({
    onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); setOver(u) } },
    onDragLeave: () => setOver(null),
    onDrop: (e: DragEvent) => { e.preventDefault(); setOver(null); onDrop(e.dataTransfer.getData(DRAG), u) },
  })
  /** Grid rows run from the top, units from the bottom. */
  const row = (u: number) => rack.units - u + 1

  return (
    <section className="rack" aria-label={rack.name}>
      <div className="rack-head">
        <input aria-label="Rack name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === 'Enter') rename() }} />
        <select aria-label={`Height of ${rack.name}`} value={rack.units} onChange={(e) => {
          const units = Number(e.target.value)
          if (units < highest) return notify(`Something is still mounted at unit ${highest}`)
          edit((r) => { r.units = units })
        }}>
          {[...new Set([6, 9, 12, 15, 18, 22, 27, 32, 36, 42, 47, rack.units])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}U</option>)}
        </select>
        <button className="icon" aria-label={`Delete ${rack.name}`} title="Delete rack. Its devices stay." onClick={() => change((l) => removeRack(l, rack.id))}><Trash2 size={15} /></button>
      </div>
      <div className="rack-units" style={{ gridTemplateRows: `repeat(${rack.units}, 30px)` }}>
        {Array.from({ length: rack.units }, (_, i) => i + 1).map((u) => (
          <div key={u} className={`unit ${over === u ? 'over' : ''}`} style={{ gridRow: row(u) }} {...target(u)}><span>{u}</span></div>
        ))}
        {inside.map((d) => {
          const top = d.u + d.height - 1
          return (
            <button key={d.id} draggable className={`mounted ${selected === d.id ? 'on' : ''}`} style={{ gridRow: `${row(top)} / span ${d.height}` }}
              onDragStart={(e) => e.dataTransfer.setData(DRAG, d.id)} onClick={() => select({ type: 'device', id: d.id })} {...target(top)}>
              <KindIcon kind={d.kind} size={15} /> <b>{d.name}</b> <MiniPorts d={d} lab={lab} /> <StatusDot id={d.id} />
            </button>
          )
        })}
      </div>
    </section>
  )
}

function MiniPorts({ d, lab }: { d: Device; lab: Lab }) {
  const { copper, sfp, two } = portRows(d)
  return (
    <span className={`mini ${two ? 'two' : ''}`} aria-hidden>
      {[...copper, ...sfp].map((p) => (
        <i key={p.id} className={p.mode} style={{ '--net': lab.networks.find((n) => n.id === p.untagged)?.color ?? '#566375' } as React.CSSProperties}>
          {p.uplink && <ArrowUp size={7} strokeWidth={4} />}
        </i>
      ))}
    </span>
  )
}
