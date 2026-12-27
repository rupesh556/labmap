import { TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Backup } from './Backup'
import { KindIcon } from './icons'
import { KIND_LIST, KINDS, networkOf, newDevice, problems, typeLabel, type Device, type Kind } from './model'
import { StatusDot } from './Status'
import { useStore } from './store'
import { TypeDialog, type TypeChoice } from './Types'
import { VlanButton } from './Vlans'

type Column = 'name' | 'kind' | 'ip' | 'mac' | 'network' | 'host'
const COLUMNS: [Column, string][] = [['name', 'Name'], ['kind', 'Type'], ['ip', 'IP address'], ['mac', 'MAC address'], ['network', 'Network'], ['host', 'Runs on']]

export function Inventory() {
  const { lab, change, select, selected } = useStore()
  const [making, setMaking] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ by: Column; down: boolean }>({ by: 'name', down: false })

  const rows = useMemo(() => {
    const cell = (d: Device): Record<Column, string> => ({
      name: d.name, kind: typeLabel(lab, d), ip: d.ip, mac: d.mac,
      network: networkOf(lab, d)?.name ?? '', host: lab.devices.find((x) => x.id === d.parent)?.name ?? '',
    })
    const q = query.trim().toLowerCase()
    return lab.devices
      .map((d) => ({ d, cells: cell(d) }))
      .filter(({ d, cells }) => !q || [...Object.values(cells), d.model, d.os, d.notes, ...d.services.map((s) => s.name)].some((v) => v.toLowerCase().includes(q)))
      .sort((a, b) => {
        const [x, y] = [a.cells[sort.by], b.cells[sort.by]]
        if (!x || !y) return x ? -1 : y ? 1 : 0 // empty cells last, either way
        return x.localeCompare(y, undefined, { numeric: true }) * (sort.down ? -1 : 1)
      })
  }, [lab, query, sort])
  function add({ kind, type }: TypeChoice) {
    const own = useStore.getState().lab.types.find((t) => t.id === type)
    const d = newDevice(kind, own && { type: own.id, name: own.name })
    change((l) => { l.devices.push(d) })
    setQuery('')
    select({ type: 'device', id: d.id })
  }
  const issues = useMemo(() => problems(lab), [lab])

  return (
    <main className="page">
      <div className="page-head">
        <h1>Inventory</h1>
        <input type="search" placeholder="Search devices" aria-label="Search devices" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="page-tools">
        <select aria-label="Add a device" value="" onChange={(e) => {
          const v = e.target.value
          const own = lab.types.find((t) => t.id === v)
          if (v === 'new type') setMaking(true)
          else add(own ? { kind: own.kind, type: own.id } : { kind: v as Kind, type: null })
        }}>
          <option value="" disabled>Add a device…</option>
          {lab.types.length > 0 && <optgroup label="Your types">{lab.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
          <optgroup label="Built in">{KIND_LIST.filter((k) => k !== 'vm' && k !== 'container').map((k) => <option key={k} value={k}>{KINDS[k].label}</option>)}</optgroup>
          <option value="new type">Create or remove a type…</option>
        </select>
        {making && <TypeDialog onClose={() => setMaking(false)} onMade={add} />}
        <VlanButton>Edit VLANs</VlanButton>
        <Backup />
      </div>
      {issues.length > 0 && (
        <section className="problems">
          <h2><TriangleAlert size={16} aria-hidden /> {issues.length} {issues.length === 1 ? 'problem' : 'problems'}</h2>
          <ul>
            {issues.map((p) => {
              const target = p.device ? { type: 'device' as const, id: p.device } : p.link ? { type: 'link' as const, id: p.link } : null
              return <li key={p.text}>{target ? <button className="text" onClick={() => select(target)}>{p.text}</button> : p.text}</li>
            })}
          </ul>
        </section>
      )}
      {rows.length === 0 ? (
        <p className="hint">{lab.devices.length ? 'No device matches your search.' : 'No devices yet. Add one above, or find them under Discover.'}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                {COLUMNS.map(([id, label]) => (
                  <th key={id} aria-sort={sort.by === id ? (sort.down ? 'descending' : 'ascending') : undefined}>
                    <button className="text" onClick={() => setSort({ by: id, down: sort.by === id && !sort.down })}>{label}{sort.by === id && (sort.down ? ' ↓' : ' ↑')}</button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ d, cells }) => (
                <tr key={d.id} className={selected?.id === d.id ? 'on' : ''} onClick={() => select({ type: 'device', id: d.id })}>
                  <td><StatusDot id={d.id} /></td>
                  <td><button className="text name"><KindIcon kind={d.kind} size={16} /> {cells.name}</button></td>
                  <td>{cells.kind}</td>
                  <td className="mono">{cells.ip}</td>
                  <td className="mono">{cells.mac}</td>
                  <td>{cells.network && <><i className="swatch" style={{ background: networkOf(lab, d)!.color }} /> {cells.network}</>}</td>
                  <td>{cells.host}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  )
}
