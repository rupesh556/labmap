import type { ReactNode } from 'react'

const NETS = ['#58a6ff', '#56c271', '#f0883e', '#c58af9']
const CABLES: { d: string; net?: number; idle?: boolean }[] = [
  { d: 'M300 74C300 110 190 96 190 132' }, { d: 'M300 74C300 110 410 96 410 132', idle: true },
  { d: 'M190 176C190 222 172 206 172 246' }, { d: 'M410 176C410 222 208 196 208 246', idle: true },
  { d: 'M262 292C262 340 128 318 128 368' }, { d: 'M316 292V368' }, { d: 'M370 292C370 340 500 318 500 368' },
  { d: 'M88 408C88 440 56 432 56 468', net: 0 }, { d: 'M150 408C150 440 162 432 162 468', net: 1 },
  { d: 'M316 408C316 440 268 432 268 468', net: 2 }, { d: 'M340 408C340 440 374 432 374 468', net: 0 },
  { d: 'M470 408C470 440 462 432 462 468', net: 3 }, { d: 'M530 408C530 440 552 432 552 468', net: 3 },
]
const used: Record<string, number> = { '0 6': 0, '0 14': 1, '1 20': 2, '1 26': 0 }

function Box({ x, y, w, h = 44, name, ports = 0, off }: { x: number; y: number; w: number; h?: number; name: string; ports?: number; off?: boolean }) {
  return (
    <g className={off ? 'idle' : undefined}>
      <rect className="art-box" x={x - w / 2} y={y} width={w} height={h} rx="6" />
      <text x={ports ? x - w / 2 + 12 : x} y={y + (ports ? 17 : h / 2 + 4)} textAnchor={ports ? 'start' : 'middle'}>{name}</text>
      {Array.from({ length: ports }, (_, i) => (
        <rect key={i} x={x - w / 2 + 12 + i * 12} y={y + h - 16} width="8" height="8" rx="1.5" className="art-port" style={i % 7 === 1 ? { fill: NETS[used[`0 ${i}`] ?? i % 4] } : undefined} />
      ))}
    </g>
  )
}

/** The first thing anybody sees: what LabMap is for, beside the password form. */
export function Gate({ children }: { children: ReactNode }) {
  return (
    <main className="gate">
      <section className="gate-story">
        <h1>See how your network is really connected</h1>
        <svg viewBox="0 0 608 512" role="img" aria-label="The internet, two firewalls of which one stands by, a core switch, and the switches and devices behind it">
          {CABLES.map((c) => (
            <g key={c.d} style={{ stroke: c.net === undefined ? undefined : NETS[c.net] }} className={c.idle ? 'art-cable idle' : 'art-cable'}>
              <path d={c.d} />{!c.idle && <path d={c.d} className="art-data" />}
            </g>
          ))}
          <Box x={300} y={34} w={120} h={40} name="Internet" />
          <Box x={190} y={132} w={170} name="Firewall 1 · Active" />
          <Box x={410} y={132} w={170} name="Firewall 2 · Standby" off />
          <Box x={300} y={246} w={324} h={46} name="Core switch" ports={25} />
          <Box x={120} y={368} w={156} h={40} name="Office" ports={11} />
          <Box x={328} y={368} w={156} h={40} name="Cameras" ports={11} />
          <Box x={506} y={368} w={156} h={40} name="Wi-Fi" ports={11} />
          {[['PC', 56], ['NAS', 162], ['Camera', 268], ['Printer', 374], ['AP 1', 462], ['AP 2', 552]].map(([n, x]) => <Box key={n} x={x as number} y={468} w={76} h={32} name={n as string} />)}
        </svg>
        <ul>
          <li><b>Every port</b> What is plugged in, trunk or access, and which VLANs</li>
          <li><b>Every path</b> Which way data goes, cable by cable, in 3D</li>
          <li><b>Every takeover</b> Which firewall is working, and which one stands by</li>
        </ul>
      </section>
      <div className="gate-side">{children}</div>
    </main>
  )
}
