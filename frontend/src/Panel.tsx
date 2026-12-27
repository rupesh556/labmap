import { ChevronDown, ExternalLink, Eye, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { KindIcon } from './icons'
import {
  addNetwork, descendants, findPort, freeUnit, isIp, isMac, isSubnet, isUrl, linkAt, netLabel, newDevice, newPort, pairOf, parallelCables, rackRefusal, removeNetwork,
  removePort, setMode, setParent, setTagged, setUntagged, speedLabel, SPEEDS, uid, type CheckMethod, type Device, type Kind, type Lab, type Link, type Network, type Pair, type Port, type PortMode, type PortType,
} from './model'
import { deleteSelected, isSynced, useStore } from './store'
import { TypeSelect } from './Types'

/** Commits on blur or Enter, so typing is one undo step and half-typed values are never saved. */
function Field({ label, value, onCommit, check, multiline, placeholder, mono, max = 200 }: {
  label: string; value: string; onCommit: (v: string) => void; check?: (v: string) => string | null
  multiline?: boolean; placeholder?: string; mono?: boolean; max?: number
}) {
  const [text, setText] = useState(value)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setText(value); setError(null) }, [value])
  function commit() {
    const v = text.trim()
    const problem = check?.(v) ?? null
    setError(problem)
    if (!problem && v !== value) onCommit(v)
  }
  const props = {
    value: text, placeholder, maxLength: max, onBlur: commit, 'aria-invalid': !!error, className: mono ? 'mono' : undefined,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
  }
  return (
    <label className="field">
      <span>{label}</span>
      {multiline ? <textarea rows={4} {...props} /> : <input {...props} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />}
      {error && <small className="error" role="alert">{error}</small>}
    </label>
  )
}

function Select({ label, value, onChange, children }: { label: string; value: string | number; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>{children}</select>
    </label>
  )
}

const needed = (v: string) => (v ? null : 'Enter a name')
const optional = (ok: (v: string) => boolean, message: string) => (v: string) => (!v || ok(v) ? null : message)
const portNumber = (v: string) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 65535 ? null : 'Enter a port from 1 to 65535')

export function Panel() {
  const { lab, selected, select } = useStore()
  const device = selected?.type === 'device' ? lab.devices.find((d) => d.id === selected.id) : undefined
  const link = selected?.type === 'link' ? lab.links.find((l) => l.id === selected.id) : undefined
  return (
    <aside className="panel" aria-label="Details">
      {device || link ? <button className="icon close" aria-label="Close details" onClick={() => select(null)}><X size={16} /></button> : null}
      {device ? <DevicePanel key={device.id} d={device} lab={lab} /> : link ? <LinkPanel key={link.id} link={link} lab={lab} /> : <Networks lab={lab} />}
    </aside>
  )
}

function DevicePanel({ d, lab }: { d: Device; lab: Lab }) {
  const { change, select } = useStore.getState()
  const edit = (f: (x: Device) => void) => change((l) => f(l.devices.find((x) => x.id === d.id)!))
  const inside = new Set([d.id, ...descendants(lab, d.id).map((x) => x.id)])
  const guests = lab.devices.filter((x) => x.parent === d.id)
  const method = d.check.method

  function addGuest(kind: Kind) {
    const guest = newDevice(kind, { parent: d.id, name: kind === 'vm' ? 'New VM' : 'New container' })
    change((l) => { l.devices.push(guest) })
    select({ type: 'device', id: guest.id })
  }

  return (
    <>
      <h2><KindIcon kind={d.kind} /> {d.name}</h2>
      <Field label="Name" value={d.name} check={needed} max={100} onCommit={(v) => edit((x) => { x.name = v })} />
      <label className="field"><span>Type</span><TypeSelect value={d} onChange={(v) => edit((x) => { x.kind = v.kind; x.type = v.type })} /></label>
      <Field label="IP address" mono value={d.ip} placeholder="192.168.1.10" check={optional(isIp, 'Enter an IPv4 address such as 192.168.1.10')} onCommit={(v) => edit((x) => { x.ip = v })} />
      {d.addresses.length > 0 && (
        <div className="field"><span>Also has these addresses</span>
          <ul className="addresses">{d.addresses.map((ip) => (
            <li key={ip}><code>{ip}</code><button className="icon" aria-label={`Remove address ${ip}`} title="Remove" onClick={() => edit((x) => { x.addresses = x.addresses.filter((a) => a !== ip) })}><X size={13} /></button></li>
          ))}</ul>
        </div>
      )}
      <Field label="MAC address" mono value={d.mac} placeholder="aa:bb:cc:dd:ee:ff" check={optional(isMac, 'Enter six pairs such as aa:bb:cc:dd:ee:ff')} onCommit={(v) => edit((x) => { x.mac = v.toLowerCase() })} />
      <Select label="Runs on" value={d.parent ?? ''} onChange={(v) => change((l) => setParent(l, d.id, v || null))}>
        <option value="">Its own hardware</option>
        {lab.devices.filter((x) => !inside.has(x.id) && x.kind !== 'internet').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </Select>

      <section>
        <h3>Status check</h3>
        <div className="row">
          <Select label="Method" value={method} onChange={(v) => edit((x) => { x.check = { method: v as CheckMethod, port: v === 'tcp' ? x.check.port ?? 22 : null } })}>
            <option value="none">Off</option><option value="ping">Ping</option><option value="tcp">TCP port</option>
            <option value="http">HTTP</option><option value="https">HTTPS</option>
          </Select>
          {['tcp', 'http', 'https'].includes(method) && (
            <Field label="Port" mono value={d.check.port?.toString() ?? ''} placeholder={{ http: '80', https: '443' }[method as string]}
              check={(v) => (!v && method !== 'tcp' ? null : portNumber(v))} onCommit={(v) => edit((x) => { x.check.port = v ? Number(v) : null })} />
          )}
        </div>
        {method !== 'none' && (d.ip ? <CheckResult id={d.id} /> : <p className="hint">Enter an IP address to start checking.</p>)}
      </section>

      {(d.kind === 'router' || pairOf(lab, d.id)) && <Failover d={d} lab={lab} />}
      {!d.parent && d.kind !== 'internet' && (
        <section>
          <h3>Plugged into</h3>
          {d.uplinks.length > 0 && <ul className="addresses">{d.uplinks.map((u) => {
            const name = lab.devices.find((x) => x.id === u)?.name ?? '?'
            return <li key={u}>{name}<button className="icon" aria-label={`Not plugged into ${name}`} title="Remove" onClick={() => edit((x) => { x.uplinks = x.uplinks.filter((y) => y !== u) })}><X size={13} /></button></li>
          })}</ul>}
          <Select label="Add, when you don’t know the port" value="" onChange={(v) => { if (v) edit((x) => { x.uplinks = [...x.uplinks, v].slice(-8) }) }}>
            <option value="">Choose…</option>
            {lab.devices.filter((x) => !x.parent && x.id !== d.id && !d.uplinks.includes(x.id) && !x.uplinks.includes(d.id) && ['internet', 'router', 'switch', 'ap'].includes(x.kind)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        </section>
      )}
      {!d.parent && <Ports d={d} lab={lab} />}
      {!d.parent && lab.racks.length > 0 && <RackPlace d={d} lab={lab} />}

      <section>
        <h3>Runs on this device</h3>
        {guests.map((g) => (
          <button key={g.id} className="line" onClick={() => select({ type: 'device', id: g.id })}><KindIcon kind={g.kind} size={15} /> {g.name}</button>
        ))}
        <div className="row">
          <button onClick={() => addGuest('vm')}><Plus size={14} aria-hidden /> VM</button>
          <button onClick={() => addGuest('container')}><Plus size={14} aria-hidden /> Container</button>
        </div>
      </section>

      <section>
        <h3>Details</h3>
        <Field label="Model" value={d.model} onCommit={(v) => edit((x) => { x.model = v })} />
        <Field label="Operating system" value={d.os} onCommit={(v) => edit((x) => { x.os = v })} />
        <Field label="Web page" value={d.url} placeholder="https://…" check={optional(isUrl, 'Start with http:// or https://')} onCommit={(v) => edit((x) => { x.url = v })} />
        {isUrl(d.url) && <a href={d.url} target="_blank" rel="noreferrer">Open web page <ExternalLink size={13} aria-hidden /></a>}
        {d.services.length > 0 && <p className="hint">Services found: {d.services.map((s) => `${s.name} :${s.port}`).join(', ')}</p>}
        <Field label="Notes" multiline max={10000} value={d.notes} onCommit={(v) => edit((x) => { x.notes = v })} />
      </section>
      <button className="danger" onClick={deleteSelected}><Trash2 size={15} aria-hidden /> Delete device{guests.length ? ` and ${inside.size - 1} inside it` : ''}</button>
    </>
  )
}

function Failover({ d, lab }: { d: Device; lab: Lab }) {
  const { change, select } = useStore.getState()
  const pair = pairOf(lab, d.id)
  const state = useStore((s) => (pair ? s.pairs[pair.id] : undefined))
  const auto = useStore((s) => !!s.check?.auto)
  const name = (id: string) => lab.devices.find((x) => x.id === id)?.name ?? 'A deleted device'
  if (!pair) {
    const free = lab.devices.filter((x) => x.id !== d.id && x.kind === 'router' && !pairOf(lab, x.id))
    return (
      <section>
        <h3>Failover</h3>
        {free.length ? (
          <Select label="Who takes over if this one fails" value="" onChange={(v) => { if (v) change((l) => { l.pairs.push({ id: uid(), primary: d.id, standby: v, ip: '' }) }) }}>
            <option value="">Nobody</option>
            {free.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        ) : <p className="hint">If a second firewall takes over when this one fails, add it to the diagram first.</p>}
      </section>
    )
  }
  const other = pair.primary === d.id ? pair.standby : pair.primary
  const edit = (f: (p: Pair) => void) => change((l) => f(l.pairs.find((p) => p.id === pair.id)!))
  const past = (state?.history ?? []).slice(0, 5)
  return (
    <section>
      <h3>Failover</h3>
      <p>Paired with <button className="text link" onClick={() => select({ type: 'device', id: other })}>{name(other)}</button></p>
      {state && (
        <div className={`pair-state ${state.active === pair.standby || !state.active ? 'odd' : ''}`}>
          <b>{state.active ? `${name(state.active)} ${auto ? 'is working now' : 'was working at the last check'}` : "Can't tell which one is working"}</b>
          <small>{state.reason}.</small>
          {state.down.map((id) => id !== state.active && <small key={id}>{name(id)} is off or unreachable{state.active ? ', so there is no backup right now' : ''}.</small>)}
          {state.answers === false && <small>The shared IP address doesn't answer a ping.</small>}
        </div>
      )}
      <Select label="Normally working" value={pair.primary} onChange={(v) => edit((p) => { if (v !== p.primary) [p.primary, p.standby] = [p.standby, p.primary] })}>
        {[pair.primary, pair.standby].map((id) => <option key={id} value={id}>{name(id)}</option>)}
      </Select>
      <Field label="Shared IP address (the gateway your devices use)" mono value={pair.ip} placeholder="192.168.1.1" check={optional(isIp, 'Enter an IPv4 address such as 192.168.1.1')} onCommit={(v) => edit((p) => { p.ip = v })} />
      {past.length > 0 && (
        <div>
          <h4>History</h4>
          <ul className="history">
            {past.map((h, i) => <li key={h.at}><time>{new Date(h.at * 1000).toLocaleString()}</time> {name(h.device)} {i === state!.history.length - 1 ? 'was working' : 'took over'}</li>)}
          </ul>
        </div>
      )}
      <button onClick={() => change((l) => { l.pairs = l.pairs.filter((p) => p.id !== pair.id) })}>End this pair</button>
    </section>
  )
}

function RackPlace({ d, lab }: { d: Device; lab: Lab }) {
  const { change, notify } = useStore.getState()
  function put(rack: string | null, u: number, height: number) {
    const no = rack && rackRefusal(lab, d.id, rack, u, height)
    if (no) return notify(no)
    change((l) => { Object.assign(l.devices.find((x) => x.id === d.id)!, { rack, u, height }) })
  }
  function move(rack: string) {
    if (!rack) return put(null, 1, d.height)
    const u = freeUnit(lab, d.id, rack, d.height)
    if (u === null) return notify('That rack has no room for it')
    put(rack, u, d.height)
  }
  const whole = (max: number) => (v: string) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= max ? null : `1 to ${max}`)
  return (
    <section>
      <h3>Rack</h3>
      <div className="row">
        <Select label="In" value={d.rack ?? ''} onChange={move}>
          <option value="">No rack</option>
          {lab.racks.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </Select>
        {d.rack && <Field label="Unit" mono value={String(d.u)} check={whole(60)} onCommit={(v) => put(d.rack, Number(v), d.height)} />}
        <Field label="Height (U)" mono value={String(d.height)} check={whole(20)} onCommit={(v) => put(d.rack, d.u, Number(v))} />
      </div>
    </section>
  )
}

function CheckResult({ id }: { id: string }) {
  const s = useStore((st) => st.statuses[id])
  if (!s) return <p className="hint">Waiting for the first check…</p>
  return (
    <p className="hint"><i className={`dot ${s.up ? 'up' : 'down'}`} /> {s.up ? `Online, answered in ${s.ms} ms` : 'Offline'}. Since {new Date(s.since * 1000).toLocaleString()}</p>
  )
}

function Ports({ d, lab }: { d: Device; lab: Lab }) {
  const { change, setView } = useStore.getState()
  const sync = useStore((s) => s.syncs[d.id])
  const [open, setOpen] = useState<string | null>(null)
  const [count, setCount] = useState(1)
  const edit = (id: string, f: (p: Port, l: Lab) => void) => change((l) => f(findPort(l, { device: d.id, port: id })!, l))

  function addPorts() {
    change((l) => {
      const ports = l.devices.find((x) => x.id === d.id)!.ports
      let n = ports.length + 1
      for (let i = 0; i < count && ports.length < 512; i++) {
        while (ports.some((p) => p.name === String(n))) n++
        ports.push(newPort(String(n)))
      }
    })
    setAll(true)
  }

  // A switch has dozens of free ports; the interesting ones come first
  const busy = d.ports.filter((p) => p.uplink || p.mode === 'trunk' || linkAt(lab, { device: d.id, port: p.id }))
  const [all, setAll] = useState(d.ports.length <= 12)
  const shown = all ? d.ports : busy
  return (
    <section>
      <h3>Ports <small>{d.ports.length}</small></h3>
      <button onClick={() => setView('ports')}>Open port table</button>
      {shown.map((p) => {
        const end = { device: d.id, port: p.id }
        const link = linkAt(lab, end)
        const far = link && (link.a.device === d.id ? link.b : link.a)
        const peer = far && lab.devices.find((x) => x.id === far.device)?.name
        const net = lab.networks.find((n) => n.id === p.untagged)
        const locked = isSynced(sync, p)
        return (
          <div key={p.id} className="port-edit">
            <button className="line" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
              <i className="swatch" style={{ background: net?.color ?? 'transparent' }} /> <b>{p.name}</b>
              <span>{peer ? (p.type === 'wifi' ? 'Wi-Fi in use' : peer) : 'free'}</span>
              {p.uplink && <em>uplink</em>} {p.mode === 'trunk' && <em>trunk</em>} <ChevronDown size={14} aria-hidden />
            </button>
            {open === p.id && (
              <div className="port-form">
                <div className="row">
                  <Field label="Name" value={p.name} max={20} check={needed} onCommit={(v) => edit(p.id, (x) => { x.name = v })} />
                  <Select label="Kind" value={p.type} onChange={(v) => edit(p.id, (x, l) => {
                    // A cable can't stay on a port that became Wi-Fi, nor the other way round
                    if ((x.type === 'wifi') !== (v === 'wifi')) l.links = l.links.filter((k) => ![k.a, k.b].some((e) => e.device === d.id && e.port === p.id))
                    x.type = v as PortType
                  })}>
                    <option value="rj45">RJ45</option><option value="sfp">SFP</option><option value="wifi">Wi-Fi</option>
                  </Select>
                  {p.type !== 'wifi' && (
                    <Select label="Speed" value={p.speed} onChange={(v) => edit(p.id, (x) => { x.speed = Number(v) })}>
                      {SPEEDS.map((s) => <option key={s} value={s}>{speedLabel(s)}</option>)}
                    </Select>
                  )}
                </div>
                <fieldset disabled={locked}>
                  <Select label="Mode" value={p.mode} onChange={(v) => edit(p.id, (x) => setMode(x, v as PortMode))}>
                    <option value="access">Access</option><option value="trunk">Trunk</option>
                  </Select>
                  <Select label={p.mode === 'trunk' ? 'Native VLAN (untagged)' : 'VLAN'} value={p.untagged ?? ''} onChange={(v) => edit(p.id, (x) => setUntagged(x, v || null))}>
                    <option value="">None</option>
                    {lab.networks.map((n) => <option key={n.id} value={n.id}>{netLabel(n)}</option>)}
                  </Select>
                </fieldset>
                {p.mode === 'trunk' && lab.networks.length > 0 && (
                  <fieldset disabled={locked}>
                    <legend>Tagged VLANs</legend>
                    {lab.networks.filter((n) => n.id !== p.untagged).map((n) => (
                      <label key={n.id} className="check">
                        <input type="checkbox" checked={p.tagged.includes(n.id)} onChange={(e) => edit(p.id, (x) => setTagged(x, n.id, e.target.checked))} />
                        <i className="swatch" style={{ background: n.color }} /> {netLabel(n)}
                      </label>
                    ))}
                  </fieldset>
                )}
                {locked && <p className="hint">Mode and VLANs come from the real switch.</p>}
                <label className="check">
                  <input type="checkbox" checked={p.uplink} onChange={(e) => edit(p.id, (x) => { x.uplink = e.target.checked })} /> Uplink
                </label>
                <button className="danger" onClick={() => change((l) => removePort(l, end))}><Trash2 size={14} aria-hidden /> Delete port</button>
              </div>
            )}
          </div>
        )
      })}
      {!all && <button onClick={() => setAll(true)}>Show {d.ports.length - busy.length} free ports</button>}
      {!sync?.following && <div className="row">
        <input type="number" min={1} max={48} value={count} aria-label="How many ports to add" onChange={(e) => setCount(Math.max(1, Math.min(48, Number(e.target.value) || 1)))} />
        <button onClick={addPorts}><Plus size={14} aria-hidden /> Add {count === 1 ? 'port' : 'ports'}</button>
      </div>}
    </section>
  )
}

function LinkPanel({ link, lab }: { link: Link; lab: Lab }) {
  const { change, select } = useStore.getState()
  const wifi = findPort(lab, link.a)?.type === 'wifi'
  return (
    <>
      <h2>{wifi ? 'Wi-Fi link' : 'Cable'}</h2>
      {[link.a, link.b].map((e) => {
        const d = lab.devices.find((x) => x.id === e.device)!
        const p = findPort(lab, e)!
        return (
          <button key={e.device} className="line" onClick={() => select({ type: 'device', id: d.id })}>
            <KindIcon kind={d.kind} size={15} /> <b>{d.name}</b> <span>{wifi ? p.name : `port ${p.name}, ${speedLabel(p.speed)}`}</span>
          </button>
        )
      })}
      {(link.lacp || parallelCables(lab, link).length > 1) && !wifi && (
        <label className="check">
          <input type="checkbox" checked={link.lacp} onChange={(e) => change((l) => {
            for (const x of parallelCables(l, link)) x.lacp = e.target.checked
          })} /> Bond all cables between these two (LACP)
        </label>
      )}
      {link.auto && <p className="hint">Drawn from what the switches report. If you move the cable, it moves here too.</p>}
      <Field label="Label" value={link.label} onCommit={(v) => change((l) => { l.links.find((x) => x.id === link.id)!.label = v })} />
      <button className="danger" onClick={deleteSelected}><Trash2 size={15} aria-hidden /> Delete {wifi ? 'link' : 'cable'}</button>
    </>
  )
}

function Networks({ lab }: { lab: Lab }) {
  const { change, toggleLit } = useStore.getState()
  const lit = useStore((s) => s.lit)
  const [open, setOpen] = useState<string | null>(null)
  const edit = (id: string, f: (n: Network) => void) => change((l) => f(l.networks.find((x) => x.id === id)!))
  const add = () => change((l) => { setOpen(addNetwork(l, l.networks.length ? `Network ${l.networks.length + 1}` : 'LAN', null).id) })
  return (
    <>
      <h2>Networks</h2>
      <p className="hint">Each network gives its ports and cables a colour. The eye shows only that one.</p>
      <div className="networks-list">
        {lab.networks.map((n) => (
          <div key={n.id} className={`network ${lit === n.id ? 'lit' : ''}`}>
            <div className="network-head">
              <button className="line" aria-expanded={open === n.id} onClick={() => setOpen(open === n.id ? null : n.id)}>
                <i className="swatch" style={{ background: n.color }} /> <b>{n.name}</b>
                <span>{[n.vlan && `VLAN ${n.vlan}`, n.subnet].filter(Boolean).join(' · ')}</span> <ChevronDown size={14} aria-hidden />
              </button>
              <button className="icon" aria-pressed={lit === n.id} aria-label={`Show only ${n.name}`} title={`Show only ${n.name}`} onClick={() => toggleLit(n.id)}><Eye size={15} /></button>
            </div>
            {open === n.id && (
              <div className="network-form">
                <div className="row">
                  <label className="field color"><span>Colour</span>
                    <ColorInput value={n.color} onCommit={(v) => edit(n.id, (x) => { x.color = v })} />
                  </label>
                  <Field label="Name" value={n.name} max={100} check={needed} onCommit={(v) => edit(n.id, (x) => { x.name = v })} />
                </div>
                <div className="row">
                  <Field label="VLAN" mono value={n.vlan?.toString() ?? ''} placeholder="none"
                    check={(v) => (!v || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 4094) ? null : '1 to 4094')}
                    onCommit={(v) => edit(n.id, (x) => { x.vlan = v ? Number(v) : null })} />
                  <Field label="Subnet" mono value={n.subnet} placeholder="192.168.1.0/24" check={optional(isSubnet, 'Such as 192.168.1.0/24')} onCommit={(v) => edit(n.id, (x) => { x.subnet = v })} />
                </div>
                <button className="danger" onClick={() => change((l) => removeNetwork(l, n.id))}><Trash2 size={14} aria-hidden /> Delete network</button>
              </div>
            )}
          </div>
        ))}
      </div>
      <button onClick={add}><Plus size={14} aria-hidden /> Add network</button>
    </>
  )
}

/** The colour picker fires while it is dragged; only the final colour is one undo step. */
function ColorInput({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [color, setColor] = useState(value)
  useEffect(() => setColor(value), [value])
  useEffect(() => {
    if (color === value) return
    const t = setTimeout(() => onCommit(color), 400)
    return () => clearTimeout(t)
  })
  return <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
}
