import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { test } from 'node:test'
import { inSubnet, isIp, isSubnet, linkRefusal, newDevice, problems, removeDevice, removeNetwork, setParent, uid, type Lab } from './model'

globalThis.crypto ??= webcrypto as Crypto

function lab(): Lab {
  return {
    networks: [
      { id: 'lan', name: 'LAN', vlan: 10, subnet: '192.168.1.0/24', color: '#58a6ff' },
      { id: 'iot', name: 'IoT', vlan: 20, subnet: '192.168.20.0/24', color: '#58a6ff' },
    ],
    devices: [newDevice('switch', { id: 'sw', name: 'sw' }), newDevice('server', { id: 'srv', name: 'srv' }), newDevice('phone', { id: 'ph', name: 'ph' })],
    links: [],
  }
}
const end = (l: Lab, device: string, i = 0) => ({ device, port: l.devices.find((d) => d.id === device)!.ports[i].id })
const cable = (l: Lab) => l.links.push({ id: uid(), a: end(l, 'sw'), b: end(l, 'srv'), label: '' })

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
