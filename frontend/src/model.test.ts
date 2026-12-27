import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { test } from 'node:test'
import {
  cablesLost, freeUnit, inSubnet, isIp, isSubnet, linkRefusal, newDevice, normalize, pairOf, parallelCables, pickPorts, portRanges, problems, rackRefusal,
  removeDevice, removeNetwork, removeRack, setMode, setParent, setTagged, setUntagged, setWiredPorts, uid, type Lab,
} from './model'

globalThis.crypto ??= webcrypto as Crypto

function lab(): Lab {
  return {
    networks: [
      { id: 'lan', name: 'LAN', vlan: 10, subnet: '192.168.1.0/24', color: '#58a6ff' },
      { id: 'iot', name: 'IoT', vlan: 20, subnet: '192.168.20.0/24', color: '#58a6ff' },
    ],
    devices: [newDevice('switch', { id: 'sw', name: 'sw' }), newDevice('server', { id: 'srv', name: 'srv' }), newDevice('phone', { id: 'ph', name: 'ph' })],
    links: [],
    racks: [],
    pairs: [],
  }
}
const end = (l: Lab, device: string, i = 0) => ({ device, port: l.devices.find((d) => d.id === device)!.ports[i].id })
const cable = (l: Lab) => l.links.push({ id: uid(), a: end(l, 'sw'), b: end(l, 'srv'), label: '', lacp: false, auto: false })

test('address checks', () => {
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
