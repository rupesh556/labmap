import {
  BatteryCharging, Box, Boxes, Cctv, Cloud, Cpu, HardDrive, Lightbulb, Monitor, Network, Printer, Router, Server,
  Smartphone, Wifi, type LucideIcon,
} from 'lucide-react'
import type { Kind } from './model'

const ICONS: Record<Kind, LucideIcon> = {
  internet: Cloud, router: Router, switch: Network, ap: Wifi, server: Server, nas: HardDrive, vm: Boxes, container: Box,
  pc: Monitor, phone: Smartphone, printer: Printer, camera: Cctv, iot: Lightbulb, ups: BatteryCharging, other: Cpu,
}

export function KindIcon({ kind, size = 18 }: { kind: Kind; size?: number }) {
  const Icon = ICONS[kind]
  return <Icon size={size} strokeWidth={1.75} aria-hidden />
}
