import { ChevronDown, ExternalLink, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { KindIcon } from './icons'
import {
  descendants, findPort, isIp, isMac, isSubnet, isUrl, KIND_LIST, KINDS, linkAt, NETWORK_COLORS, newDevice, newPort, removeNetwork,
  removePort, setParent, speedLabel, SPEEDS, uid, type CheckMethod, type Device, type Kind, type Lab, type Link, type Network, type Port, type PortType,
} from './model'
import { deleteSelected, useStore } from './store'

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
      <Select label="Type" value={d.kind} onChange={(v) => edit((x) => { x.kind = v as Kind })}>
        {KIND_LIST.map((k) => <option key={k} value={k}>{KINDS[k].label}</option>)}
      </Select>
      <Field label="IP address" mono value={d.ip} placeholder="192.168.1.10" check={optional(isIp, 'Enter an IPv4 address such as 192.168.1.10')} onCommit={(v) => edit((x) => { x.ip = v })} />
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

      {!d.parent && <Ports d={d} lab={lab} />}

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

function CheckResult({ id }: { id: string }) {
  const s = useStore((st) => st.statuses[id])
  if (!s) return <p className="hint">Waiting for the first check…</p>
  return (
    <p className="hint"><i className={`dot ${s.up ? 'up' : 'down'}`} /> {s.up ? `Online, answered in ${s.ms} ms` : 'Offline'}. Since {new Date(s.since * 1000).toLocaleString()}</p>
  )
}

function Ports({ d, lab }: { d: Device; lab: Lab }) {
  const { change } = useStore.getState()
  const [open, setOpen] = useState<string | null>(null)
  const [count, setCount] = useState(1)
  const edit = (id: string, f: (p: Port, l: Lab) => void) => change((l) => f(findPort(l, { device: d.id, port: id })!, l))

  function addPorts() {
    change((l) => {
      const ports = l.devices.find((x) => x.id === d.id)!.ports
      let n = ports.length + 1
      for (let i = 0; i < count && ports.length < 128; i++) {
        while (ports.some((p) => p.name === String(n))) n++
        ports.push(newPort(String(n)))
      }
    })
  }

  return (
    <section>
      <h3>Ports <small>{d.ports.length}</small></h3>
      {d.ports.map((p) => {
        const end = { device: d.id, port: p.id }
        const link = linkAt(lab, end)
        const far = link && (link.a.device === d.id ? link.b : link.a)
        const peer = far && lab.devices.find((x) => x.id === far.device)?.name
        const net = lab.networks.find((n) => n.id === p.untagged)
        return (
          <div key={p.id} className="port-edit">
            <button className="line" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
              <i className="swatch" style={{ background: net?.color ?? 'transparent' }} /> <b>{p.name}</b>
              <span>{peer ? (p.type === 'wifi' ? 'Wi-Fi in use' : peer) : 'free'}</span>
              {p.tagged.length > 0 && <em>trunk</em>} <ChevronDown size={14} aria-hidden />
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
                <Select label="Network (untagged)" value={p.untagged ?? ''} onChange={(v) => edit(p.id, (x) => { x.untagged = v || null; x.tagged = x.tagged.filter((t) => t !== v) })}>
                  <option value="">None</option>
                  {lab.networks.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                </Select>
                {lab.networks.length > 0 && (
                  <fieldset>
                    <legend>Tagged VLANs (trunk)</legend>
                    {lab.networks.filter((n) => n.id !== p.untagged).map((n) => (
                      <label key={n.id} className="check">
                        <input type="checkbox" checked={p.tagged.includes(n.id)}
                          onChange={(e) => edit(p.id, (x) => { x.tagged = e.target.checked ? [...x.tagged, n.id] : x.tagged.filter((t) => t !== n.id) })} />
                        <i className="swatch" style={{ background: n.color }} /> {n.name}
                      </label>
                    ))}
                  </fieldset>
                )}
                <button className="danger" onClick={() => change((l) => removePort(l, end))}><Trash2 size={14} aria-hidden /> Delete port</button>
              </div>
            )}
          </div>
        )
      })}
      <div className="row">
        <input type="number" min={1} max={48} value={count} aria-label="How many ports to add" onChange={(e) => setCount(Math.max(1, Math.min(48, Number(e.target.value) || 1)))} />
        <button onClick={addPorts}><Plus size={14} aria-hidden /> Add {count === 1 ? 'port' : 'ports'}</button>
      </div>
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
      <Field label="Label" value={link.label} onCommit={(v) => change((l) => { l.links.find((x) => x.id === link.id)!.label = v })} />
      <button className="danger" onClick={deleteSelected}><Trash2 size={15} aria-hidden /> Delete {wifi ? 'link' : 'cable'}</button>
    </>
  )
}

function Networks({ lab }: { lab: Lab }) {
  const { change } = useStore.getState()
  const edit = (id: string, f: (n: Network) => void) => change((l) => f(l.networks.find((x) => x.id === id)!))
  const add = () => change((l) => {
    const color = NETWORK_COLORS.find((c) => !l.networks.some((n) => n.color === c)) ?? NETWORK_COLORS[l.networks.length % NETWORK_COLORS.length]
    l.networks.push({ id: uid(), name: l.networks.length ? `Network ${l.networks.length + 1}` : 'LAN', vlan: null, subnet: '', color })
  })
  return (
    <>
      <h2>Networks</h2>
      <p className="hint">Networks and VLANs give ports, cables and cards their colour. Select a device to edit it.</p>
      {lab.networks.map((n) => (
        <div key={n.id} className="network">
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
            <button className="icon" aria-label={`Delete network ${n.name}`} title="Delete network" onClick={() => change((l) => removeNetwork(l, n.id))}><Trash2 size={15} /></button>
          </div>
        </div>
      ))}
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
