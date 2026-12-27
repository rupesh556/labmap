import { TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { StatusDot } from './Diagram'
import { KindIcon } from './icons'
import { networkOf, problems, typeLabel, type Device } from './model'
import { useStore } from './store'

type Column = 'name' | 'kind' | 'ip' | 'mac' | 'network' | 'host'
const COLUMNS: [Column, string][] = [['name', 'Name'], ['kind', 'Type'], ['ip', 'IP address'], ['mac', 'MAC address'], ['network', 'Network'], ['host', 'Runs on']]

export function Inventory() {
  const { lab, select, selected } = useStore()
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
  const issues = useMemo(() => problems(lab), [lab])

  return (
    <main className="page">
      <div className="page-head">
        <h1>Inventory</h1>
        <input type="search" placeholder="Search devices" aria-label="Search devices" value={query} onChange={(e) => setQuery(e.target.value)} />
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
        <p className="hint">{lab.devices.length ? 'No device matches your search.' : 'No devices yet. Add them in the diagram or find them under Discover.'}</p>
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
