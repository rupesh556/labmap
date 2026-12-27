import {
  BatteryCharging, Box, Boxes, Cctv, Cloud, Cpu, HardDrive, Lightbulb, Monitor, Network, Printer, Router, Server,
  Smartphone, Wifi, type LucideIcon,
} from 'lucide-react'
import type { Kind, Port } from './model'

const ICONS: Record<Kind, LucideIcon> = {
  internet: Cloud, router: Router, switch: Network, ap: Wifi, server: Server, nas: HardDrive, vm: Boxes, container: Box,
  pc: Monitor, phone: Smartphone, printer: Printer, camera: Cctv, iot: Lightbulb, ups: BatteryCharging, other: Cpu,
}

export function KindIcon({ kind, size = 18 }: { kind: Kind; size?: number }) {
  const Icon = ICONS[kind]
  return <Icon size={size} strokeWidth={1.75} aria-hidden />
}

/** The socket itself: RJ45 with its latch and contacts, an SFP cage, or Wi-Fi waves. Colour comes from --jack. */
export function JackShape({ type }: { type: Port['type'] }) {
  if (type === 'wifi')
    return (
      <svg className="jack-shape" width="28" height="28" viewBox="0 0 28 28" aria-hidden>
        <circle className="jack-frame" cx="14" cy="14" r="13" />
        <path className="jack-waves" d="M7 12.5a10 10 0 0 1 14 0M10 16a5.6 5.6 0 0 1 8 0M14 19.6v.1" />
      </svg>
    )
  const sfp = type === 'sfp'
  const w = sfp ? 46 : 36
  return (
    <svg className="jack-shape" width={w} height="28" viewBox={`0 0 ${w} 28`} aria-hidden>
      <rect className="jack-frame" x=".75" y=".75" width={w - 1.5} height="26.5" rx="3.5" />
      {sfp ? <rect className="jack-hole" x="6" y="7.5" width="34" height="13" rx="1" />
        : <><path className="jack-hole" d="M7 23V11h4.5V8h3V5h7v3h3v3H29v12z" /><path className="jack-pins" d="M11 23v-4M13.8 23v-4M16.6 23v-4M19.4 23v-4M22.2 23v-4M25 23v-4" /></>}
    </svg>
  )
}
