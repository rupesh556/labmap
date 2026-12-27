import { Plus, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { KindIcon } from './icons'
import type { Kind } from './model'
import { useStore } from './store'
import { applyPlan, part, planRefusal, readPlan, type Low, type Part, type Plan } from './plan'

const FIRST = ['LAN switch', 'Wi-Fi switch 1', 'Wi-Fi switch 2']

/** The user tells how the network is built: firewalls, core, the main switches, and what hangs under those. */
export function StructureDialog({ onClose }: { onClose: () => void }) {
  const { lab, change, notify } = useStore()
  const [plan, setPlan] = useState<Plan>(() => readPlan(lab))
  // Rows that are still to be chosen: the usual three when nothing is known yet
  const [open, setOpen] = useState<string[]>(() => (readPlan(lab).main.length ? [] : FIRST))
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => { box.current!.showModal() }, [])

  const device = (id: string | null) => lab.devices.find((d) => d.id === id)
  const gear = (kind: Kind) => lab.devices.filter((d) => d.kind === kind && !d.parent)
  /** Takes a device out of wherever it stands; a switch that is let go returns to the list below. */
  function choose(place: (p: Plan, picked: Part | null) => void, value: string, name: string, old: Part | null) {
    setError('')
    const next = structuredClone(plan)
    const d = device(value)
    const picked = value === 'new' ? part(name) : d ? part(name, d) : null
    if (d) {
      next.low = next.low.filter((l) => l.id !== d.id)
      next.main = next.main.filter((m) => m.id !== d.id || m.key === old?.key)
      if (next.core?.id === d.id) next.core = null
      if (next.wall?.id === d.id) next.wall = null
      if (next.standby?.id === d.id) next.standby = null
    }
    place(next, picked)
    if (old?.id && old.id !== d?.id && device(old.id)?.kind === 'switch') next.low.unshift({ key: old.id, id: old.id, name: old.name, kind: 'switch', up: '' })
    setPlan(next)
  }
  const edit = (f: (p: Plan) => void) => { setError(''); const next = structuredClone(plan); f(next); setPlan(next) }

  const row = (label: string, kind: Kind, value: Part | null, name: string, place: (p: Plan, picked: Part | null) => void, rename: (p: Plan) => Part | null | undefined, extra?: React.ReactNode, none = 'Choose…') => (
    <div className="part" key={value?.key ?? label}>
      <span className="part-label"><KindIcon kind={kind} size={17} /> {label}</span>
      <select aria-label={label} value={value ? value.id ?? 'new' : ''} onChange={(e) => choose(place, e.target.value, name, value)}>
        <option value="">{none}</option>
        {gear(kind).map((d) => <option key={d.id} value={d.id}>{d.name}{d.ip && !d.name.includes(d.ip) ? ` (${d.ip})` : ''}</option>)}
        <option value="new">Not in the list: add it</option>
      </select>
      <input aria-label={`Name of ${label}`} maxLength={100} disabled={!value} value={value?.name ?? ''} placeholder="Name" onChange={(e) => edit((p) => { const x = rename(p); if (x) x.name = e.target.value })} />
      {extra ?? <i />}
    </div>
  )
  const drop = (label: string, go: () => void) => <button type="button" className="icon" aria-label={`Remove ${label}`} title="Remove" onClick={go}><X size={15} /></button>

  const uppers: Part[] = [...(plan.core ? [plan.core] : []), ...plan.main]
  const shown = plan.low.filter((l) => `${l.name} ${device(l.id)?.ip ?? ''}`.toLowerCase().includes(filter.trim().toLowerCase()))
  const add = (kind: Low['kind']) => { setFilter(''); edit((p) => {
    const count = p.low.filter((l) => l.kind === kind).length + 1
    p.low.unshift({ ...part(`${kind === 'ap' ? 'Access point' : 'Switch'} ${count}`), kind, up: '' })
  }) }
  const waiting = shown.filter((l) => !l.up)

  function save(e: FormEvent) {
    e.preventDefault()
    const no = planRefusal(plan)
    if (no) return setError(no)
    change((l) => applyPlan(l, plan))
    notify('Structure saved. Undo brings the old one back.')
    onClose()
  }
  return createPortal(
    <dialog ref={box} className="types structure" aria-labelledby="structure-title" onClose={onClose}>
      <form onSubmit={save}>
        <div>
          <h2 id="structure-title">How is your network built?</h2>
          <p className="hint">Tell what hangs under what. The overview, the 3D view and the diagram follow it. When LabMap reads the real cables from your switches, those count first.</p>
        </div>

        <fieldset>
          <legend>Firewalls</legend>
          {row('Main', 'router', plan.wall, 'Main firewall', (p, x) => { p.wall = x }, (p) => p.wall)}
          {row('Standby', 'router', plan.standby, 'Standby firewall', (p, x) => { p.standby = x }, (p) => p.standby, undefined, 'None')}
          <p className="hint">The standby takes over when the main one fails.</p>
        </fieldset>

        <fieldset>
          <legend>Core</legend>
          {row('Core switch', 'switch', plan.core, 'Core switch', (p, x) => { p.core = x }, (p) => p.core)}
        </fieldset>

        <fieldset>
          <legend>Main switches, plugged into the core</legend>
          {plan.main.map((m, i) => row(`Main switch ${i + 1}`, 'switch', m, m.name, (p, x) => { p.main = x ? p.main.map((y) => (y.key === m.key ? x : y)) : p.main.filter((y) => y.key !== m.key) }, (p) => p.main.find((y) => y.key === m.key),
            drop(m.name, () => choose((p) => { p.main = p.main.filter((y) => y.key !== m.key) }, '', '', m))))}
          {open.map((name, i) => row(name, 'switch', null, name, (p, x) => { if (x) { p.main.push(x); setOpen(open.filter((_, k) => k !== i)) } }, () => null, drop(name, () => setOpen(open.filter((_, k) => k !== i)))))}
          <button type="button" className="add" onClick={() => setOpen([...open, `Main switch ${plan.main.length + open.length + 1}`])}><Plus size={14} aria-hidden /> Add a main switch</button>
        </fieldset>

        <fieldset>
          <legend>Everything below</legend>
          <div className="part-tools">
            <input type="search" aria-label="Filter" placeholder="Filter by name or IP" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <button type="button" onClick={() => add('switch')}><Plus size={14} aria-hidden /> Switch</button>
            <button type="button" onClick={() => add('ap')}><Plus size={14} aria-hidden /> Access point</button>
          </div>
          {waiting.length > 0 && uppers.length > 0 && (
            <label className="part-all">Put the {waiting.length} without a place under
              <select value="" onChange={(e) => { const to = e.target.value; const keys = new Set(waiting.map((l) => l.key)); edit((p) => { for (const l of p.low) if (keys.has(l.key)) l.up = to }) }}>
                <option value="">Choose…</option>{uppers.map((u) => <option key={u.key} value={u.key}>{u.name}</option>)}
              </select>
            </label>
          )}
          <div className="part-list">
            {shown.map((l) => (
              <div className="part" key={l.key}>
                <span className="part-label"><KindIcon kind={l.kind} size={17} /> {device(l.id)?.ip || (l.kind === 'ap' ? 'Access point' : 'Switch')}</span>
                <select aria-label={`${l.name} is plugged into`} value={l.up} onChange={(e) => edit((p) => { p.low.find((x) => x.key === l.key)!.up = e.target.value })}>
                  <option value="">Not known</option>
                  {uppers.map((u) => <option key={u.key} value={u.key}>{u.name}</option>)}
                  <optgroup label="Other switches">{plan.low.filter((x) => x.kind === 'switch' && x.key !== l.key).map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</optgroup>
                </select>
                <input aria-label="Name" maxLength={100} value={l.name} onChange={(e) => edit((p) => { p.low.find((x) => x.key === l.key)!.name = e.target.value })} />
                {l.id ? <i /> : drop(l.name, () => edit((p) => { p.low = p.low.filter((x) => x.key !== l.key); for (const x of p.low) if (x.up === l.key) x.up = '' }))}
              </div>
            ))}
            {!shown.length && <p className="hint">{plan.low.length ? 'Nothing matches.' : 'No other switches or access points yet.'}</p>}
          </div>
        </fieldset>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="types-buttons"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Save structure</button></div>
      </form>
    </dialog>, document.body)
}

export function StructureButton({ className, children }: { className?: string; children: React.ReactNode }) {
  const [on, setOn] = useState(false)
  return <><button type="button" className={className} onClick={() => setOn(true)}>{children}</button>{on && <StructureDialog onClose={() => setOn(false)} />}</>
}
