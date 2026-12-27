import { Play, Radar, Square } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { api, type Host, type Survey, type TreeNode } from './api'
import { KindIcon } from './icons'
import { Infra } from './Infra'
import { inSubnet, subnetRange } from './model'
import { useStore } from './store'

const STEPS = { scan: 'Looking for subnets and devices', ask: 'Asking the devices which of them are switches and firewalls', read: 'Reading ports, VLANs and cables from the switches' }

/** The whole network on one page: its subnets, its VLANs, and the way from the internet down to every device. */
export function Overview() {
  const { lab, rev, save, setView } = useStore()
  const [survey, setSurvey] = useState<Survey | null>(null)
  const [hosts, setHosts] = useState<Host[]>([])
  const [community, setCommunity] = useState('')
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const [s, h, sync] = await Promise.all([api.survey(), api.discovered(), api.sync()])
      setSurvey(s)
      setHosts(h)
      setError('')
      await useStore.getState().applySync(sync)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  // A new revision is a change in the diagram, or something read from a switch
  useEffect(() => { void refresh() }, [refresh, rev])
  const running = !!survey?.running
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => void refresh(), 1500)
    return () => clearInterval(t)
  }, [running, refresh])

  async function act(call: () => Promise<Survey>) {
    try { setSurvey(await call()); setError('') } catch (e) { setError((e as Error).message) }
  }
  const start = (e: FormEvent) => { e.preventDefault(); void act(() => api.startSurvey(community)); setCommunity('') }

  const vlans = useMemo(() => lab.networks.filter((n) => n.vlan !== null).sort((a, b) => a.vlan! - b.vlan!).map((n) => {
    const on = lab.devices.filter((d) => d.kind === 'switch').map((d) => ({
      name: d.name, access: d.ports.filter((p) => p.mode === 'access' && p.untagged === n.id).length,
      trunk: d.ports.filter((p) => p.mode === 'trunk' && (p.untagged === n.id || p.tagged.includes(n.id))).length,
    })).filter((d) => d.access || d.trunk)
    return { n, on, access: on.reduce((s, d) => s + d.access, 0), trunk: on.reduce((s, d) => s + d.trunk, 0) }
  }), [lab])

  if (!survey) return <main className="page"><h1>Overview</h1>{error ? <p className="error" role="alert">{error}</p> : <p className="hint">Loading…</p>}</main>
  const { subnets, scan, tree } = survey
  // Seen in the last scan of its subnet, or not any more
  const inside = subnets.map((s) => {
    const all = hosts.filter((h) => inSubnet(h.ip, s.cidr))
    return { s, all, online: s.scanned === null ? all : all.filter((h) => h.last_seen >= s.scanned!) }
  })
  const online = new Set(inside.flatMap((x) => x.online.map((h) => h.id))).size
  const gear = lab.devices.filter((d) => d.kind === 'switch').length
  const mapped = survey.at !== null || subnets.length > 0

  return (
    <main className="page overview">
      <div className="page-head">
        <h1>Overview</h1>
        {survey.at !== null && <span className="hint">Mapped {new Date(survey.at * 1000).toLocaleString()}</span>}
      </div>

      {running ? (
        <section className="survey" role="status">
          <Radar size={22} className="turning" aria-hidden />
          <div>
            <b>{STEPS[survey.step as keyof typeof STEPS] ?? 'Starting'}</b>
            <p className="hint">
              {survey.step !== 'scan' ? 'This takes up to a minute.' : scan.searching ? 'Finding out which subnets there are…'
                : `${scan.done} of ${scan.total} addresses checked, ${scan.found} devices found`}
            </p>
          </div>
          {survey.step === 'scan' && !scan.searching && <progress value={scan.done} max={scan.total || 1} aria-label="Addresses checked" />}
          <button onClick={() => void act(api.stopSurvey)}><Square size={14} aria-hidden /> Stop</button>
        </section>
      ) : (
        <form className="survey" onSubmit={start}>
          <label className="field"><span>SNMP community of your switches and firewalls</span>
            <input type="password" autoComplete="off" value={community} placeholder={survey.known ? 'Saved. Enter one to add another' : 'For example public'} onChange={(e) => setCommunity(e.target.value)} />
          </label>
          <button className="primary" disabled={save !== 'saved'}><Play size={15} aria-hidden /> Map my network</button>
          <p className="hint">Finds the subnets, devices, switches, VLANs and cables by itself. It only reads. {survey.known ? '' : 'Without a community it finds the subnets and devices, but not the VLANs and ports. '}
            Several communities: put a space between them. It is sent to the devices found that could be a switch or firewall.</p>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {survey.error && !running && <p className="error" role="alert">{survey.error}</p>}
      {survey.at !== null && !running && survey.gear === 0 && (
        <p className="note">{survey.asked ? 'No switch or firewall answered. Check that SNMP v2c is on there, that the community is right, and that this server’s IP address is allowed to ask.'
          : 'No SNMP community was given, so the VLANs and switch ports are not known yet.'}</p>
      )}
      {!running && survey.unread.length > 0 && (
        <p className="note">Looks like network equipment, but didn’t answer over SNMP: {survey.unread.map((u) => `${u.name || 'Unknown'} (${u.ip})`).join(', ')}</p>
      )}

      {mapped && (
        <dl className="tiles">
          {([[subnets.length, 'Subnets'], [vlans.length, 'VLANs'], [gear, gear === 1 ? 'Switch' : 'Switches'], [online, 'Devices online']] as const).map(([n, label]) => (
            <div key={label}><dt>{label}</dt><dd>{n}</dd></div>
          ))}
        </dl>
      )}

      {mapped && (
        <section>
          <h2>Infrastructure</h2>
          <p className="hint">The moving lines show which way most data went at the last check, in Mbit/s down and up. Press a VLAN to see the cables that carry it. A dashed line is a standby, or a guess.</p>
          <Infra roots={tree.roots} subnets={subnets} hosts={hosts} />
        </section>
      )}

      {subnets.length > 0 && (
        <section>
          <h2>Subnets</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Subnet</th><th>Addresses</th><th>Router</th><th>VLAN</th><th>Devices</th><th>How it was found</th></tr></thead>
              <tbody>
                {inside.map(({ s, all, online }) => {
                  const net = lab.networks.find((n) => n.subnet === s.cidr) ?? (s.vlan === null ? undefined : lab.networks.find((n) => n.vlan === s.vlan))
                  const vlan = s.vlan ?? net?.vlan
                  return (
                    <tr key={s.cidr}>
                      <td className="mono">{s.cidr}{!s.sure && <small>size is a guess</small>}</td>
                      <td className="mono">{subnetRange(s.cidr)}</td>
                      <td className="mono">{s.gateway || '–'}</td>
                      <td>{vlan ? <>{net && <i className="swatch" style={{ background: net.color }} />} {vlan}{net && net.name !== `VLAN ${vlan}` && <small>{net.name}</small>}</> : 'Not known'}</td>
                      <td>{s.scanned === null && !all.length ? 'Not scanned' : <>{online.length} online{all.length > online.length && <small>{all.length - online.length} seen before</small>}</>}</td>
                      <td>{s.how}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {vlans.length > 0 && (
        <section>
          <h2>VLANs</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>VLAN ID</th><th>Name</th><th>Subnet</th><th>Access ports</th><th>Trunk ports</th><th>On</th></tr></thead>
              <tbody>
                {vlans.map(({ n, on, access, trunk }) => (
                  <tr key={n.id}>
                    <td><i className="swatch" style={{ background: n.color }} /> <b>{n.vlan}</b></td>
                    <td>{n.name}</td>
                    <td className="mono">{n.subnet || subnets.filter((s) => s.vlan === n.vlan).map((s) => s.cidr).join(', ') || '–'}</td>
                    <td>{access}</td><td>{trunk}</td>
                    <td>{on.map((d) => d.name).join(', ') || 'No port'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tree.roots.length > 0 && (
        <section>
          <h2>From start to end</h2>
          <p className="hint">Where data comes in is at the top. Every step to the right is one cable further, with the port it goes through. A line without anything below it is an end.</p>
          <ul className="way">{tree.roots.map((n) => <Step key={n.id} n={n} />)}</ul>
          {tree.unplaced > 0 && <p className="hint">{tree.unplaced} more {tree.unplaced === 1 ? 'device was' : 'devices were'} found, but no switch told the port. <button className="text" onClick={() => setView('discover')}>See them under Discover</button></p>}
        </section>
      )}
    </main>
  )
}

function Step({ n }: { n: TreeNode }) {
  const { find } = useStore()
  const vlan = n.mode === 'trunk' ? ['Trunk', n.untagged && `native ${n.untagged}`, n.tagged.length && `VLAN ${n.tagged.join(' ')}`].filter(Boolean).join(', ') : n.untagged ? `VLAN ${n.untagged}` : ''
  const line = (
    <>
      {n.port && <span className="way-port" title="Port on the device above">{n.port}</span>}
      <KindIcon kind={n.kind} size={16} />
      {n.id ? <button className="text" onClick={(e) => { e.preventDefault(); find(n.id) }}>{n.name}</button> : <span>{n.name}</span>}
      {(n.ip || n.mac) && <code>{n.ip || n.mac}</code>}
      {n.own_port && <span className="hint">arrives at {n.own_port}</span>}
      {vlan && <span className="way-vlan">{vlan}</span>}
      {n.more > 0 && <span className="hint">and {n.more} more on this port</span>}
    </>
  )
  if (!n.children.length) return <li><div className="way-line">{line}</div></li>
  return (
    <li>
      <details open>
        <summary className="way-line">{line}</summary>
        <ul>{n.children.map((c, i) => <Step key={c.id || `${c.port} ${c.mac} ${i}`} n={c} />)}</ul>
      </details>
    </li>
  )
}
