import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { test } from 'node:test'
import type { PairState, Subnet, Sync, TreeNode } from './api'
import { layers } from './layers'
import { buildWorld, wayOut } from './landscape'
import { buildGraph, route, waiting } from './graph'
import { around, uplinks, ways, wireLabel, wiring } from './wiring'
import { applyPlan, planRefusal, readPlan } from './plan'
import { foldGateways, lanes, lanesOn, mainWall, strayGateways } from './lanes'
import {
  cablesLost, freeUnit, inSubnet, isIp, isSubnet, linkRefusal, newDevice, normalize, pairOf, parallelCables, pickPorts, portRanges, problems, rackRefusal,
  removeDevice, removeNetwork, removeType, typeLabel, typeRefusal, removeRack, setMode, setParent, setTagged, setUntagged, setWiredPorts, uid, type Lab, newPort, type Kind, type Port, subnetRange, findPort, toldLinks, portVlans,
} from './model'

globalThis.crypto ??= webcrypto as Crypto

function lab(): Lab {
  return {
    networks: [
      { id: 'lan', name: 'LAN', vlan: 10, subnet: '192.168.1.0/24', color: '#58a6ff', source: null, port: '' },
      { id: 'iot', name: 'IoT', vlan: 20, subnet: '192.168.20.0/24', color: '#58a6ff', source: null, port: '' },
    ],
    devices: [newDevice('switch', { id: 'sw', name: 'sw' }), newDevice('server', { id: 'srv', name: 'srv' }), newDevice('phone', { id: 'ph', name: 'ph' })],
    links: [],
    racks: [],
    pairs: [],
    types: [],
  }
}
const end = (l: Lab, device: string, i = 0) => ({ device, port: l.devices.find((d) => d.id === device)!.ports[i].id })
const cable = (l: Lab) => l.links.push({ id: uid(), a: end(l, 'sw'), b: end(l, 'srv'), label: '', lacp: false, auto: false })

test('address checks', () => {
  assert.equal(subnetRange('192.168.2.0/23'), '192.168.2.1 – 192.168.3.254')
  assert.equal(subnetRange('10.0.0.8/29'), '10.0.0.9 – 10.0.0.14')
  assert.ok(isIp('192.168.1.10') && isIp('10.0.0.1') && isIp('0.0.0.0'))
  assert.ok(!isIp('192.168.1') && !isIp('256.1.1.1') && !isIp('01.2.3.4'))
  assert.ok(isSubnet('10.0.0.0/8') && !isSubnet('10.0.0.0') && !isSubnet('10.0.0.0/33') && !isSubnet('10.0.0.0/8/1'))
  assert.ok(inSubnet('192.168.1.200', '192.168.1.0/24') && !inSubnet('192.168.2.1', '192.168.1.0/24'))
  assert.ok(inSubnet('223.1.1.1', '0.0.0.0/0'))
})

test('a wired port takes one cable, and never a Wi-Fi link', () => {
  const l = lab()
  assert.equal(linkRefusal(l, end(l, 'sw'), end(l, 'srv')), null)
  cable(l)
  assert.match(linkRefusal(l, end(l, 'sw'), end(l, 'srv'))!, /already has a cable/)
  assert.match(linkRefusal(l, end(l, 'sw', 1), end(l, 'ph'))!, /Wi-Fi/)
  assert.match(linkRefusal(l, end(l, 'sw', 1), end(l, 'sw', 2))!, /itself/)
})

test('removing a host removes what runs on it and its cables', () => {
  const l = lab()
  cable(l)
  l.devices.push(newDevice('vm', { id: 'vm', parent: 'srv' }), newDevice('container', { id: 'ct', parent: 'vm' }))
  removeDevice(l, 'srv')
  assert.deepEqual(l.devices.map((d) => d.id), ['sw', 'ph'])
  assert.equal(l.links.length, 0)
})

test('deleting a device ends its failover pair', () => {
  const l = lab()
  l.pairs.push({ id: 'p', primary: 'sw', standby: 'srv', ip: '' })
  assert.equal(pairOf(l, 'srv')?.id, 'p')
  removeDevice(l, 'srv')
  assert.equal(pairOf(l, 'sw'), undefined)
})

test('moving a device into a host drops its cables', () => {
  const l = lab()
  cable(l)
  setParent(l, 'srv', 'sw')
  assert.equal(l.links.length, 0)
})

test('problems: duplicate IP, wrong subnet, VLAN mismatch; removing the network clears its ports', () => {
  const l = lab()
  cable(l)
  l.devices[0].ports[0].untagged = 'lan'
  l.devices[1].ports[0].untagged = 'iot'
  l.devices[1].ip = l.devices[2].ip = '192.168.1.5'
  const text = problems(l).map((p) => p.text).join('\n')
  assert.match(text, /IP 192.168.1.5 is used by srv and ph/)
  assert.match(text, /srv: 192.168.1.5 is outside IoT/)
  assert.match(text, /sw port 1 is in LAN, but srv port eth0 is in IoT/)
  removeNetwork(l, 'iot')
  assert.equal(l.devices[1].ports[0].untagged, null)
})

test('port modes: tagging makes a trunk, access drops the tags, the native VLAN is never tagged', () => {
  const p = lab().devices[0].ports[0]
  setUntagged(p, 'lan')
  setTagged(p, 'iot', true)
  setTagged(p, 'lan', true)
  assert.deepEqual([p.mode, p.untagged, p.tagged], ['trunk', 'lan', ['iot']])
  setUntagged(p, 'iot')
  assert.deepEqual([p.mode, p.untagged, p.tagged], ['trunk', 'iot', []])
  setTagged(p, 'lan', true)
  setMode(p, 'access')
  assert.deepEqual([p.mode, p.untagged, p.tagged], ['access', 'iot', []])
})

test('port ranges are written and read', () => {
  assert.equal(portRanges(['1', '2', '3', '5', 'SFP1', 'SFP2', '1/e1', '1/e2', 'wan']), '1-3, 5, SFP1-2, 1/e1-2, wan')
  const l = lab()
  const ports = l.devices[0].ports
  assert.deepEqual(pickPorts(ports, '1-3, 8'), { ids: [0, 1, 2, 7].map((i) => ports[i].id) })
  assert.deepEqual(pickPorts(ports, '1, 99'), { unknown: '99' })
  setWiredPorts(l, 'sw', { rj45: 24, sfp: 2, rj45Speed: 1000, sfpSpeed: 10000 })
  assert.deepEqual(pickPorts(l.devices[0].ports, 'sfp1-2'), { ids: l.devices[0].ports.slice(24).map((p) => p.id) })
})

test('changing the number of ports keeps the first ones and says which cables go', () => {
  const l = lab()
  l.links.push({ id: uid(), a: end(l, 'sw', 7), b: end(l, 'srv'), label: '', lacp: false, auto: false })
  const first = l.devices[0].ports[0].id
  const plan = { rj45: 5, sfp: 0, rj45Speed: 1000, sfpSpeed: 10000 }
  assert.equal(cablesLost(l, l.devices[0], plan), 1)
  setWiredPorts(l, 'sw', plan)
  assert.deepEqual([l.devices[0].ports.length, l.devices[0].ports[0].id, l.links.length], [5, first, 0])
})

test('racks: devices never overlap, and stay when the rack goes', () => {
  const l = lab()
  l.racks.push({ id: 'r', name: 'Main', units: 4 })
  Object.assign(l.devices[0], { rack: 'r', u: 1, height: 2 })
  assert.match(rackRefusal(l, 'srv', 'r', 2, 1)!, /sw is already there/)
  assert.match(rackRefusal(l, 'srv', 'r', 4, 2)!, /doesn't fit/)
  assert.equal(rackRefusal(l, 'sw', 'r', 2, 2), null)
  assert.equal(freeUnit(l, 'srv', 'r', 2), 3)
  assert.equal(freeUnit(l, 'srv', 'r', 3), null)
  removeRack(l, 'r')
  assert.deepEqual([l.racks.length, l.devices.length, l.devices[0].rack], [0, 3, null])
})

test('problems between switches: trunk against access, missing tags, a bond of one', () => {
  const l = lab()
  l.devices.push(newDevice('switch', { id: 'sw2', name: 'sw2' }))
  l.links.push({ id: 'k', a: end(l, 'sw'), b: end(l, 'sw2'), label: '', lacp: true, auto: false })
  const [a, b] = [l.devices[0].ports[0], l.devices[3].ports[0]]
  const text = () => problems(l).map((p) => p.text).join('\n')
  setTagged(a, 'iot', true)
  assert.match(text(), /sw port 1 is trunk, but sw2 port 1 is access/)
  setMode(b, 'trunk')
  assert.match(text(), /sw port 1 tags IoT, but sw2 port 1 doesn't/)
  assert.match(text(), /has only one cable/)
  setTagged(b, 'iot', true)
  l.links.push({ id: 'k2', a: end(l, 'sw', 1), b: end(l, 'sw2', 1), label: '', lacp: true, auto: false })
  assert.equal(parallelCables(l, l.links[0]).length, 2)
  assert.equal(text(), '')
})

test('older labs get what they lack', () => {
  const l = lab()
  const old = JSON.parse(JSON.stringify(l))
  delete old.racks
  for (const d of old.devices) {
    for (const k of ['rack', 'u', 'height']) delete d[k]
    for (const p of d.ports) for (const k of ['mode', 'uplink', 'ifindex']) delete p[k]
  }
  assert.deepEqual(normalize(old), l)
  old.devices[0].ports[0].tagged = ['iot']
  assert.equal(normalize(old).devices[0].ports[0].mode, 'trunk')
})

/** Internet, two firewalls, a core switch, a floor switch; a PC in VLAN 10, a camera in VLAN 20. */
function office() {
  const l: Lab = { networks: [], devices: [], links: [], racks: [], pairs: [], types: [] }
  const net = (vlan: number) => { const id = `v${vlan}`; l.networks.push({ id, name: id, vlan, subnet: '', color: '#58a6ff', source: null, port: '' }); return id }
  const [v10, v20] = [net(10), net(20)]
  for (const [id, kind, n] of [['net', 'internet', 2], ['f1', 'router', 2], ['f2', 'router', 2], ['core', 'switch', 6], ['floor', 'switch', 4], ['pc', 'pc', 1], ['cam', 'camera', 1]] as const)
    l.devices.push(newDevice(kind, { id, name: id, ports: Array.from({ length: n }, (_, i) => ({ ...newPort(String(i + 1)), id: String(i + 1), ifindex: kind === 'switch' ? i + 1 : null })) }))
  const join = (a: string, b: string) => { const [x, y] = [a, b].map((s) => { const [device, port] = s.split(' '); return { device, port } }); l.links.push({ id: `${a}-${b}`, a: x, b: y, label: '', lacp: false, auto: false }) }
  join('net 1', 'f1 1'); join('net 2', 'f2 1'); join('f1 2', 'core 1'); join('f2 2', 'core 2'); join('core 3', 'floor 1'); join('floor 2', 'pc 1'); join('floor 3', 'cam 1')
  const port = (d: string, p: string) => findPort(l, { device: d, port: p })!
  for (const p of [port('core', '1'), port('core', '2'), port('core', '3'), port('floor', '1')]) Object.assign(p, { mode: 'trunk', tagged: [v10, v20] })
  port('floor', '2').untagged = v10
  port('floor', '3').untagged = v20
  port('core', '5').untagged = v10
  l.pairs = [{ id: 'p', primary: 'f1', standby: 'f2', ip: '' }]
  return { l, port }
}
const via = (hops: ReturnType<typeof route>) => hops?.map((h) => (h.reverse ? h.edge.a : h.edge.b).node).join(' ')

test('the way data takes: through the working firewall, and between VLANs too', () => {
  const { l, port } = office()
  const g = buildGraph(l, {})
  const f1 = waiting(l, {}, null)
  assert.equal(via(route(l, g, 'pc', 'net', f1)), 'floor core f1 net')
  assert.equal(via(route(l, g, 'net', 'pc', f1)), 'f1 core floor pc')
  assert.equal(via(route(l, g, 'pc', 'cam', f1)), 'floor core f1 core floor cam')
  assert.equal(via(route(l, g, 'pc', 'net', waiting(l, {}, 'f1'))), 'floor core f2 net')
  assert.equal(via(route(l, g, 'pc', 'net', waiting(l, { p: { active: 'f2' } as PairState }, null))), 'floor core f2 net')
  assert.equal(via(route(l, g, 'f2', 'core', f1)), 'core')
  // The trunk doesn't carry the PC's VLAN: no way
  port('core', '3').tagged = ['v20']
  assert.equal(route(l, buildGraph(l, {}), 'pc', 'net', f1), null)
  assert.equal(route(l, g, 'pc', 'pc', f1), null)
})

test('the 3D view shows what a switch sees, and which way the measured data goes', () => {
  const { l, port } = office()
  const sync: Sync = { following: true, read: 1, error: '', up: { 1: true, 4: false, 5: true, 6: true }, traffic: { 1: [80, 5], 5: [1, 2] }, seen: { 5: { count: 1, names: ['nas'], neighbour: '' } } }
  const g = buildGraph(l, { core: sync })
  const core = g.edges.find((e) => e.id === 'f1 2-core 1')!
  assert.deepEqual([core.there, core.back], [80, 5]) // into the core from the firewall, and out to it
  const nas = g.edges.find((e) => e.b.node === 'core:5')!
  assert.deepEqual([nas.there, nas.back, g.nodes.get('core:5')!.name, g.nodes.get('core:6')!.name], [2, 1, 'nas', 'Unknown device'])
  assert.equal(g.nodes.has('core:4'), false)
  assert.equal(via(route(l, g, 'pc', 'core:5', waiting(l, {}, null))), 'floor core core:5')
  const places = [...g.nodes.values()]
  assert.ok(g.nodes.get('net')!.y > g.nodes.get('f1')!.y && g.nodes.get('f1')!.y > g.nodes.get('core')!.y && g.nodes.get('core')!.y > g.nodes.get('floor')!.y)
  for (const a of places) for (const b of places)
    assert.ok(a === b || a.y !== b.y || Math.abs(a.z - b.z) > 0.6 || Math.abs(a.x - b.x) >= (a.w + b.w) / 2, `${a.name} is on ${b.name}`)
  assert.equal(portVlans(l, port('floor', '2')), 'Access, VLAN 10')
  assert.equal(portVlans(l, port('core', '1')), 'Trunk, tagged 10 20')
})

test('the network in layers', () => {
  const port = (id: string, untagged: string | null, tagged: string[] = [], ifindex: number | null = null): Port => ({ ...newPort(id), id, untagged, tagged, mode: tagged.length ? 'trunk' : 'access', ifindex })
  const l = lab()
  l.devices = [
    newDevice('router', { id: 'fw', name: 'fw', ip: '192.168.1.1', ports: [port('x0', null)] }),
    newDevice('switch', { id: 'core', name: 'core', ports: [port('c1', null, ['lan', 'iot'], 1), port('c2', null, ['lan'], 2), port('c3', null, ['lan'], 3)] }),
    newDevice('switch', { id: 'floor', name: 'floor', ports: [port('f1', null, ['lan'], 1), port('f2', null, ['lan'], 2), port('f3', 'lan', [], 3)] }),
  ]
  l.links = [['fw', 'x0', 'core', 'c1'], ['floor', 'f1', 'core', 'c2'], ['floor', 'f2', 'core', 'c3']].map(([a, p, b, q], i) => ({ id: `${i}`, a: { device: a, port: p }, b: { device: b, port: q }, label: '', lacp: false, auto: false }))
  const node = (id: string, kind: Kind, children: TreeNode[] = []): TreeNode => ({ id, name: id, kind, ip: '', port: null, own_port: null, mode: null, untagged: null, tagged: [], more: 0, children })
  const sync = { following: true, read: 1, error: '', up: {}, seen: {}, traffic: { 2: [10, 40], 3: [1, 2] } } as unknown as Sync
  const subnet = (cidr: string, vlan: number | null): Subnet => ({ cidr, vlan, gateway: '', name: '', how: '', sure: true, scanned: 100 })
  const out = layers(l, buildGraph(l, { core: sync }), [node('fw', 'router', [node('core', 'switch', [node('floor', 'switch')])])], [subnet('192.168.1.0/24', 10), subnet('10.9.0.0/24', null)], (d) => d === 'floor')
  assert.deepEqual(out.boxes.map((b) => [b.id, b.tier]), [['fw', 1], ['core', 2], ['floor', 3]])
  const both = out.lines.find((x) => x.to === 'floor')!
  // Two cables count as one line; down is away from the core
  assert.deepEqual([both.from, both.cables, both.down, both.up, [...both.nets]], ['core', 2, 42, 11, ['lan']])
  // Where a port has it for sure, or else below the firewall, through the core
  assert.deepEqual(out.zones.map((z) => [z.vlan, z.at, z.drawn, z.from?.id]), [[10, ['floor'], true, 'fw'], [20, ['core'], false, 'fw'], [null, ['core'], false, 'fw']])
})

test('own device types', () => {
  const l = lab()
  l.types.push({ id: 'bio', name: 'Biometric machine', kind: 'iot' })
  l.devices.push(newDevice('iot', { id: 'gate', type: 'bio' }))
  const gate = l.devices.at(-1)!
  assert.equal(typeLabel(l, gate), 'Biometric machine')
  assert.ok(typeRefusal(l, ' biometric MACHINE ') && typeRefusal(l, 'Printer') && typeRefusal(l, ' ') && !typeRefusal(l, 'Scanner'))
  removeType(l, 'bio')
  assert.equal(typeLabel(l, gate), 'Smart device')
  assert.deepEqual(normalize({ ...l, types: undefined } as unknown as Lab).types, [])
})

test('the whole network in 3D: every LAN has its way out, also when no cable is known', () => {
  const l = lab()
  l.networks = []
  l.links = []
  l.devices = [
    newDevice('internet', { id: 'net', name: 'Internet', ports: [newPort('1')] }),
    newDevice('router', { id: 'fw', name: 'fw', ip: '192.168.1.1', addresses: ['192.168.2.1'], ports: [newPort('w')] }),
    newDevice('router', { id: 'fw2', name: 'fw2', ip: '192.168.1.3', ports: [newPort('w')] }),
    newDevice('switch', { id: 's1', name: 's1', ip: '192.168.1.11' }), newDevice('switch', { id: 's2', name: 's2', ip: '192.168.1.12' }),
  ]
  const [a, b] = [l.devices[0].ports[0].id, l.devices[1].ports[0].id]
  l.links = [{ id: 'k', a: { device: 'net', port: a }, b: { device: 'fw', port: b }, label: '', lacp: false, auto: false }]
  const node = (id: string, kind: Kind, children: TreeNode[] = []): TreeNode => ({ id, name: id, kind, ip: '', port: null, own_port: null, mode: null, untagged: null, tagged: [], more: 0, children })
  const subnets = [1, 2].map((n): Subnet => ({ cidr: `192.168.${n}.0/24`, vlan: null, gateway: `192.168.${n}.1`, name: '', how: '', sure: true, scanned: 100 }))
  const roots = [node('net', 'internet', [node('fw', 'router')]), node('fw2', 'router'), node('s1', 'switch'), node('s2', 'switch')]
  const world = buildWorld(l, {}, roots, subnets, true)
  assert.equal(new Set(world.lans.map((x) => x.color)).size, 2)
  assert.deepEqual([world.switches, world.loose], [2, 2])
  const way = (id: string, blocked: string[] = []) => wayOut(world, `lan ${id}`, new Set(blocked)).map((h) => (h.reverse ? h.edge.a.node : h.edge.b.node))
  assert.deepEqual(way('192.168.2.0/24'), ['deck', 'fw', 'net'])
  assert.deepEqual(way('192.168.2.0/24', ['fw']), [])
  // The VLANs only when asked for; the data then sets off at the switches
  const plain = buildWorld(l, {}, roots, subnets, false)
  assert.deepEqual([[...plain.graph.nodes.keys()].filter((id) => id.startsWith('lan ')), plain.starts.map((x) => x.id)], [[], ['deck']])
  assert.equal(wayOut(plain, 'deck', new Set()).length, 2)
  // Nothing stands in anything else
  const lands = [...world.graph.nodes.values()].filter((n) => n.id.startsWith('lan '))
  for (const p of lands) for (const q of lands) if (p !== q) assert.ok(Math.abs(p.x - q.x) >= (p.w + q.w) / 2 || Math.abs(p.z - q.z) >= (p.d + q.d) / 2)
})

test('the user tells how the network is built', () => {
  const l = lab()
  l.links = []
  l.devices = [
    newDevice('router', { id: 'fw', name: 'Firewall', ip: '192.168.1.1' }), newDevice('router', { id: 'g', name: 'Router 192.168.20.1', ip: '192.168.20.1' }),
    ...['core', 'lan', 'w1', 'w2', 'a'].map((id) => newDevice('switch', { id, name: id })), newDevice('ap', { id: 'ap', name: 'ap' }),
  ]
  const plan = readPlan(l)
  assert.equal(plan.wall?.id, 'fw')
  assert.equal(planRefusal(plan), 'Choose the core switch')
  const take = (id: string) => { const x = plan.low.find((p) => p.id === id)!; plan.low = plan.low.filter((p) => p !== x); return x }
  plan.core = take('core')
  plan.main = [take('lan'), take('w1'), take('w2')]
  plan.standby = { key: 'new', id: null, name: 'Firewall 2' }
  plan.low.find((p) => p.id === 'a')!.up = 'lan'
  plan.low.find((p) => p.id === 'ap')!.up = 'w1'
  assert.equal(planRefusal(plan), null)
  applyPlan(l, plan)
  const up = (id: string) => l.devices.find((d) => d.id === id)!.uplinks
  const second = l.devices.find((d) => d.name === 'Firewall 2')!
  assert.deepEqual([up('core'), up('lan'), up('a'), up('ap')], [['fw', second.id], ['core'], ['lan'], ['w1']])
  assert.deepEqual(l.pairs.map((p) => [p.primary, p.standby]), [['fw', second.id]])
  // The box that was only a gateway is the firewall now
  assert.deepEqual([l.devices.some((d) => d.id === 'g'), l.devices.find((d) => d.id === 'fw')!.addresses], [false, ['192.168.20.1']])
  // Read again, it is the same plan, and saving that changes nothing
  const again = readPlan(l), before = JSON.stringify(l)
  assert.deepEqual([again.core?.id, again.main.map((m) => m.id), again.standby?.id], ['core', ['lan', 'w1', 'w2'], second.id])
  applyPlan(l, again)
  assert.equal(JSON.stringify(l), before)
  // What cables say already isn't drawn twice
  const told = toldLinks(l).length
  const [p, q] = [l.devices.find((d) => d.id === 'core')!, l.devices.find((d) => d.id === 'lan')!]
  l.links.push({ id: 'k', a: { device: 'core', port: p.ports[0].id }, b: { device: 'lan', port: q.ports[0].id }, label: '', lacp: false, auto: true })
  assert.equal(toldLinks(l).length, told - 1)
  again.low.find((x) => x.id === 'a')!.up = 'a'
  assert.ok(planRefusal(again))
  removeDevice(l, 'lan')
  assert.deepEqual(up('a'), [])
})

test('what a VLAN is for, where it comes from and its port', () => {
  const l = lab()
  l.links = []
  const p = (name: string, untagged: string | null): Port => ({ ...newPort(name), untagged })
  l.devices = [newDevice('router', { id: 'fw', name: 'fw', ip: '192.168.1.1' }), newDevice('router', { id: 'g', name: '192.168.20.1', ip: '192.168.20.1' }), newDevice('switch', { id: 's', name: 's', ports: [p('5', 'iot')] })]
  const subnets = ['192.168.1', '192.168.20', '192.168.30'].map((n): Subnet => ({ cidr: `${n}.0/24`, vlan: null, gateway: `${n}.1`, name: '', how: '', sure: true, scanned: null }))
  assert.equal(mainWall(l)?.id, 'fw')
  const stray = strayGateways(l)
  assert.deepEqual(stray.map((d) => d.id), ['g'])
  l.networks[1].source = 'g'
  foldGateways(l, l.devices[0], stray)
  Object.assign(l.networks[1], { port: 'X2' })
  const all = lanes(l, subnets)
  assert.deepEqual(all.map((x) => [x.vlan, x.from?.id, x.port, x.sure]), [[10, 'fw', '', true], [20, 'fw', 'X2', true], [null, 'fw', '', false]])
  assert.deepEqual([lanesOn(l, all, 'fw').length, lanesOn(l, all, 's').map((x) => x.vlan)], [3, [20]])
  removeDevice(l, 'fw')
  assert.equal(l.networks[1].source, null)
})

test('the port map: from which port to which, with the VLANs', () => {
  const l = lab()
  l.devices = [newDevice('router', { id: 'fw', name: 'Firewall' }), newDevice('switch', { id: 'a', name: 'Switch A' }), newDevice('switch', { id: 'b', name: 'Switch B' }),
    newDevice('switch', { id: 'c', name: 'Switch C', uplinks: ['a'] }), newDevice('switch', { id: 'd', name: 'Switch D' })]
  const port = (d: string, i: number) => l.devices.find((x) => x.id === d)!.ports[i]
  for (const p of [port('a', 1), port('b', 2)]) Object.assign(p, { mode: 'trunk', untagged: 'lan', tagged: ['iot'] })
  for (const i of [3, 4, 5]) port('b', i).untagged = 'iot'
  l.links = [{ id: 'up', a: end(l, 'a', 0), b: end(l, 'fw', 1), label: '', lacp: false, auto: false }, { id: 'ab', a: end(l, 'b', 2), b: end(l, 'a', 1), label: '', lacp: false, auto: false }]
  const graph = buildGraph(l, {})
  const map = wiring(l, graph)
  const card = (id: string) => map.cards.find((c) => c.id === id)!
  // Switch A port 2 goes down to port 3 of switch B, whichever end the cable was entered from
  assert.ok(card('fw').y < card('a').y && card('a').y < card('b').y)
  const wire = map.wires.find((w) => w.edge.id === 'ab')!
  assert.deepEqual([wire.from.y, wire.to.y], [card('a').y + card('a').h, card('b').y])
  assert.equal(wireLabel(l, wire.edge), 'Trunk 10, 20')
  assert.deepEqual(card('b').rows.map((r) => [r.label, r.ports]), [['Uplink', '3 to Switch A'], ['Trunk', '3'], ['20 · IoT', '4-6']])
  assert.deepEqual(ways(graph, null).map((w) => [w.from, w.port?.name, w.to, w.far?.name]), [['Firewall', 'lan1', 'Switch A', '1'], ['Switch A', undefined, 'Switch C', undefined], ['Switch A', '2', 'Switch B', '3']])
  assert.deepEqual(ways(graph, 'b').filter((w) => w.to).map((w) => [w.port?.name, w.to, w.far?.name]), [['3', 'Switch A', '2']])
  assert.deepEqual(ways(graph, null).map((w) => [w.up, w.farUp]), [[false, true], [false, true], [false, true]])
  assert.deepEqual(ways(graph, 'a').filter((w) => w.up).map((w) => w.port?.name), ['1'])
  assert.equal(ways(graph, 'b').length, 8)
  assert.ok(!map.cards.some((c) => c.id === 'd'))
  assert.deepEqual(uplinks(graph, 'a').map((u) => [u.port?.name, u.to]), [['1', 'Firewall']])
  assert.deepEqual(uplinks(graph, 'c').map((u) => [u.port, u.to]), [[null, 'Switch A']])
  assert.deepEqual(wiring(l, around(graph, 'b')).cards.map((c) => c.id).sort(), ['a', 'b'])
  // No two boxes on top of each other
  for (const x of map.cards) for (const y of map.cards) assert.ok(x === y || x.x + x.w <= y.x || y.x + y.w <= x.x || x.y + x.h <= y.y || y.y + y.h <= x.y)
})
