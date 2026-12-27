import { Plus, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { api, type Subnet } from './api'
import { addNetwork, isSubnet, portRanges, removeNetwork, type Lab } from './model'
import { useStore } from './store'
import { carries, lanes, lanesOn, laneTitle, type Lane } from './lanes'

/** The VLANs on a device, or all: what each is for, where it comes from and its port. */
export function VlanList({ all, on, color, picked, onPick }: { all: Lane[]; on?: string; color?: (l: Lane) => string | undefined; picked?: string | null; onPick?: (id: string) => void }) {
  const lab = useStore((s) => s.lab)
  const list = on ? lanesOn(lab, all, on) : all
  const at = lab.devices.find((d) => d.id === on)
  if (!list.length) return <p className="hint">{on ? 'No VLAN is known here yet.' : 'No VLAN is known yet.'}</p>
  const ports = (l: Lane) => {
    if (at?.kind !== 'switch' || !l.net) return []
    return (['access', 'trunk'] as const).flatMap((mode) => {
      const mine = at.ports.filter((p) => p.mode === mode && carries(p, l.net!.id))
      return mine.length ? [`${mode === 'access' ? 'Access' : 'Trunk'} port ${portRanges(mine.map((p) => p.name))}`] : []
    })
  }
  return (
    <ul className="lanes">
      {list.map((l) => {
        const inside = (
          <>
            <i className="swatch" style={{ background: color?.(l) ?? l.net?.color ?? 'var(--neutral)' }} />
            <b>{laneTitle(l)}</b>
            <span>{l.cidr !== laneTitle(l) && <code>{l.cidr}</code>}</span>
            <span>{[l.from && !(on && l.from.id === on) && `From ${l.from.name}${l.sure ? '' : ', probably'}`, l.port && `Port ${l.port}`, ...ports(l)].filter(Boolean).join(' · ') || 'Port not known'}</span>
          </>
        )
        return <li key={l.id}>{onPick ? <button aria-pressed={picked === l.id} onClick={() => onPick(l.id)}>{inside}</button> : <div>{inside}</div>}</li>
      })}
    </ul>
  )
}

interface Row { key: string; net: string | null; vlan: string; name: string; subnet: string; source: string; port: string; color: string; auto: string }
const rowsOf = (lab: Lab, subnets: Subnet[]): Row[] => {
  const all = lanes(lab, subnets)
  const row = (l: Pick<Lane, 'id' | 'net' | 'vlan' | 'name' | 'cidr' | 'from'>): Row => ({ key: l.id, net: l.net?.id ?? null, vlan: l.vlan?.toString() ?? '', name: l.name, subnet: l.net?.subnet || l.cidr, source: l.net?.source ?? '', port: l.net?.port ?? '', color: l.net?.color ?? '', auto: l.net?.source ? '' : l.from?.name ?? '' })
  return [...all.map(row), ...lab.networks.filter((n) => !all.some((l) => l.id === n.id)).map((n) => row({ id: n.id, net: n, vlan: n.vlan, name: n.name, cidr: n.subnet, from: undefined }))]
}

function VlanDialog({ onClose }: { onClose: () => void }) {
  const { lab, change, notify } = useStore()
  const [before, setBefore] = useState<Row[] | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [error, setError] = useState('')
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    box.current!.showModal()
    const fill = (s: Subnet[]) => { const r = rowsOf(useStore.getState().lab, s); setBefore(r); setRows(r) }
    api.survey().then((s) => fill(s.subnets), () => fill([]))
  }, [])
  const set = (key: string, more: Partial<Row>) => { setError(''); setRows((all) => all.map((r) => (r.key === key ? { ...r, ...more } : r))) }
  const gear = lab.devices.filter((d) => !d.parent && ['router', 'switch'].includes(d.kind)).sort((a, b) => a.kind.localeCompare(b.kind))

  function save(e: FormEvent) {
    e.preventDefault()
    const changed = rows.filter((r) => { const old = before?.find((b) => b.key === r.key); return !old || JSON.stringify(old) !== JSON.stringify(r) })
    const seen = new Set<string>()
    for (const r of rows) {
      const vlan = r.vlan.trim()
      if (vlan && !(/^\d+$/.test(vlan) && Number(vlan) >= 1 && Number(vlan) <= 4094)) return setError(`${vlan} is no VLAN number: use 1 to 4094`)
      if (vlan && seen.has(vlan) && changed.some((c) => c.vlan.trim() === vlan)) return setError(`VLAN ${vlan} is there twice`)
      if (vlan) seen.add(vlan)
      if (r.subnet.trim() && !isSubnet(r.subnet.trim())) return setError(`${r.subnet} is no subnet: write it such as 192.168.1.0/24`)
    }
    const empty = changed.find((r) => !r.vlan.trim() && !r.name.trim() && !r.subnet.trim())
    if (empty) return setError('Enter a VLAN number, a name or a subnet, or remove the empty line')
    const gone = (before ?? []).filter((b) => b.net && !rows.some((r) => r.key === b.key))
    if (changed.length || gone.length) {
      change((l) => {
        for (const g of gone) removeNetwork(l, g.net!)
        for (const r of changed) {
          const vlan = r.vlan.trim() ? Number(r.vlan) : null
          const name = r.name.trim() || (vlan ? `VLAN ${vlan}` : r.subnet.trim())
          const n = l.networks.find((x) => x.id === r.net) ?? addNetwork(l, name, vlan)
          Object.assign(n, { name, vlan, subnet: r.subnet.trim(), source: r.source || null, port: r.port.trim(), color: r.color || n.color })
        }
      })
      notify('VLANs saved')
    }
    onClose()
  }
  return createPortal(
    <dialog ref={box} className="types structure" aria-labelledby="vlans-title" onClose={onClose}>
      <form onSubmit={save}>
        <div><h2 id="vlans-title">VLANs</h2><p className="hint">What each VLAN is for, which device it comes from, and its port there.</p></div>
        <div className="vlan-rows">
          <div className="vlan-row head" aria-hidden><i /><span>VLAN</span><span>Used for</span><span>Subnet</span><span>Comes from</span><span>Port</span><i /></div>
          {rows.map((r) => (
            <div className="vlan-row" key={r.key}>
              <input type="color" aria-label="Colour" title="Colour" value={r.color || '#8b98a9'} onChange={(e) => set(r.key, { color: e.target.value })} />
              <input aria-label="VLAN number" className="mono" inputMode="numeric" maxLength={4} placeholder="ID" value={r.vlan} onChange={(e) => set(r.key, { vlan: e.target.value })} />
              <input aria-label="Used for" maxLength={100} placeholder="For example Cameras" value={r.name} onChange={(e) => set(r.key, { name: e.target.value })} />
              <input aria-label="Subnet" className="mono" maxLength={18} placeholder="192.168.1.0/24" value={r.subnet} onChange={(e) => set(r.key, { subnet: e.target.value })} />
              <select aria-label="Comes from" value={r.source} onChange={(e) => set(r.key, { source: e.target.value })}>
                <option value="">{r.auto ? `${r.auto} (automatic)` : 'Automatic'}</option>
                {gear.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <input aria-label="Port" maxLength={60} placeholder="Port" value={r.port} onChange={(e) => set(r.key, { port: e.target.value })} />
              {r.net || !before?.some((b) => b.key === r.key) ? <button type="button" className="icon" aria-label={`Remove ${r.name || 'this line'}`} title="Remove" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}><X size={15} /></button> : <i />}
            </div>
          ))}
          {before && !rows.length && <p className="hint">No VLAN yet.</p>}
        </div>
        <button type="button" className="add" onClick={() => setRows([...rows, { key: `new ${Date.now()}`, net: null, vlan: '', name: '', subnet: '', source: '', port: '', color: '', auto: '' }])}><Plus size={14} aria-hidden /> Add a VLAN</button>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="types-buttons"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={!before}>Save VLANs</button></div>
      </form>
    </dialog>, document.body)
}

export function VlanButton({ children }: { children: React.ReactNode }) {
  const [on, setOn] = useState(false)
  return <><button type="button" onClick={() => setOn(true)}>{children}</button>{on && <VlanDialog onClose={() => setOn(false)} />}</>
}
