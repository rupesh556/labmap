// How the network is built, as the user tells it: which device hangs under which. For where no switch can tell the cables.
import { newDevice, uid, type Kind, type Lab } from './model'
import { foldGateways, mainWall, strayGateways } from './lanes'

/** `id` is null for a device that isn't in the diagram yet. */
export interface Part { key: string; id: string | null; name: string }
/** `up` is the key of the part it is plugged into, or empty when that isn't known. */
export interface Low extends Part { kind: 'switch' | 'ap'; up: string }
export interface Plan { wall: Part | null; standby: Part | null; core: Part | null; main: Part[]; low: Low[] }

const unnamed = (name: string, ip: string) => name === ip || name === `Router ${ip}`
export const part = (name: string, d?: { id: string; name: string; ip: string }): Part => ({ key: d?.id ?? uid(), id: d?.id ?? null, name: d && !unnamed(d.name, d.ip) ? d.name : name })

/** What is known already, with the usual build for what isn't: a LAN switch and two Wi-Fi switches under the core. */
export function readPlan(lab: Lab): Plan {
  const device = new Map(lab.devices.filter((d) => !d.parent).map((d) => [d.id, d]))
  const above = (id: string) => device.get(id)?.uplinks.filter((u) => device.has(u)) ?? []
  // Cables count too, but only from a firewall down
  const cabled = (a: string, b: string) => lab.links.some((l) => (l.a.device === a && l.b.device === b) || (l.b.device === a && l.a.device === b))
  const switches = [...device.values()].filter((d) => d.kind === 'switch')
  const pair = lab.pairs.find((p) => device.has(p.primary) && device.has(p.standby))
  const wall = mainWall(lab)
  const core = wall && (switches.find((d) => above(d.id).includes(wall.id)) ?? switches.find((d) => cabled(d.id, wall.id)))
  const main = core ? switches.filter((d) => d !== core && (above(d.id).includes(core.id) || (!above(d.id).length && cabled(d.id, core.id)))) : []
  const chosen = new Set([wall?.id, core?.id, ...main.map((d) => d.id)])
  return {
    wall: wall ? part('Firewall', wall) : null,
    standby: pair ? part('Standby firewall', device.get(pair.standby)) : null,
    core: core ? part('Core switch', core) : null,
    main: main.map((d) => part(d.name, d)),
    low: [...device.values()].filter((d) => (d.kind === 'switch' || d.kind === 'ap') && !chosen.has(d.id)).map((d) => ({ key: d.id, id: d.id, name: d.name, kind: d.kind as Low['kind'], up: above(d.id)[0] ?? '' })),
  }
}

/** Why it can't be saved, or null when it can. */
export function planRefusal(plan: Plan): string | null {
  const parts = [plan.wall, plan.standby, plan.core, ...plan.main, ...plan.low].filter((p) => p !== null)
  const used = new Set<string>()
  for (const p of parts) {
    if (!p.name.trim()) return 'Give every device a name'
    if (p.id && used.has(p.id)) return `${p.name} is chosen twice`
    if (p.id) used.add(p.id)
  }
  if (!plan.wall) return 'Choose the main firewall'
  if (!plan.core) return 'Choose the core switch'
  const up = new Map(plan.low.map((l) => [l.key, l.up]))
  for (const l of plan.low)
    for (let at = l.up, steps = 0; at; at = up.get(at) ?? '', steps++) if (at === l.key || steps > plan.low.length) return `${l.name} can't hang under itself`
  return null
}

/** Enters the plan in the lab. Cables that are drawn stay as they are. */
export function applyPlan(lab: Lab, plan: Plan): void {
  let row = Math.max(0, ...lab.devices.filter((d) => !d.parent).map((d) => d.y + 260)), n = 0
  const ids = new Map<string, string>()
  const enter = (p: Part, kind: Kind) => {
    let d = p.id ? lab.devices.find((x) => x.id === p.id) : undefined
    if (!d) {
      // No ports are made up: nobody knows how many it has
      d = newDevice(kind, { ports: [], x: (n % 8) * 280, y: row + Math.floor(n / 8) * 200 })
      lab.devices.push(d)
      n++
    }
    d.name = p.name.trim().slice(0, 100)
    ids.set(p.key, d.id)
    return d
  }
  let internet = lab.devices.find((d) => d.kind === 'internet' && !d.parent)
  if (!internet) { internet = newDevice('internet', { ports: [], y: -420 }); lab.devices.push(internet) }
  const walls = [plan.wall, plan.standby].filter((p) => p !== null).map((p) => enter(p, 'router'))
  for (const d of walls) d.uplinks = [internet.id]
  // What is only a gateway address belongs to the main firewall
  if (walls[0]) foldGateways(lab, walls[0], strayGateways(lab, walls[0]).filter((d) => !walls.includes(d)))
  const core = plan.core && enter(plan.core, 'switch')
  if (core) core.uplinks = walls.map((d) => d.id)
  for (const p of plan.main) enter(p, 'switch').uplinks = core ? [core.id] : []
  const low = plan.low.map((p) => ({ p, d: enter(p, p.kind) }))
  for (const { p, d } of low) d.uplinks = p.up && ids.has(p.up) ? [ids.get(p.up)!] : []

  const [a, b] = walls.map((d) => d.id)
  const same = lab.pairs.find((p) => [p.primary, p.standby].includes(a) && [p.primary, p.standby].includes(b))
  if (same) Object.assign(same, { primary: a, standby: b })
  else {
    lab.pairs = lab.pairs.filter((p) => ![a, b].some((id) => id && [p.primary, p.standby].includes(id)))
    if (b) lab.pairs.push({ id: uid(), primary: a, standby: b, ip: '' })
  }
}
