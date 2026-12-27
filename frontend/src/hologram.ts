// Draws the graph of graph.ts with three.js: glowing outlines, and points of light that run the way the data goes.
import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CircleGeometry, Color, CubicBezierCurve3, CylinderGeometry, DoubleSide, EdgesGeometry, Group,
  IcosahedronGeometry, InstancedMesh, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Points, Raycaster,
  RingGeometry, Scene, ShaderMaterial, TubeGeometry, Vector2, Vector3, WebGLRenderer, type Material,
} from 'three'
import type { Edge, Graph, Hop, Node } from './graph'
import type { Port } from './model'

const HOLO = 0x74f1ff
const RED = 0xff6b6b
const MOST = 2000

/** What stands out. */
export interface Look {
  path: Hop[]
  pathColor: string
  focus: string | null
  /** Only these cables are lit; null for all. */
  only: Set<string> | null
  waiting: Set<string>
  down: Set<string>
  /** The colour of the data on a cable. */
  color: (e: Edge) => string
  /** A second line under a name. */
  note: (n: Node) => string
}
export interface Hologram { show: (look: Look) => void; reset: () => void; run: (on: boolean) => void; stop: () => void }

const glow = (opacity: number) => new MeshBasicMaterial({ color: HOLO, opacity, transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide })
const wire = (opacity: number) => new LineBasicMaterial({ color: HOLO, opacity, transparent: true, blending: AdditiveBlending, depthWrite: false })

/** Where a port is on the front of its device: a switch has two rows, odd ports above. */
function spot(n: Node, p: Port | null): [number, number] {
  const i = p ? n.ports.findIndex((x) => x.id === p.id) : -1
  if (i < 0 || (n.kind !== 'switch' && n.kind !== 'router')) return [0, 0]
  if (n.kind === 'router') return [(i - (Math.min(12, n.ports.length) - 1) / 2) * 0.3, 0]
  return [-n.w / 2 + 0.45 + Math.floor(i / 2) * 0.2, i % 2 ? -0.13 : 0.13]
}

export function createHologram(host: HTMLElement, g: Graph, on: { pick: (node: string) => void; hover: (edge: Edge | null, x: number, y: number) => void }): Hologram {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const renderer = new WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  const tags = document.createElement('div')
  tags.className = 'holo-tags'
  host.append(renderer.domElement, tags)
  const scene = new Scene()
  const camera = new PerspectiveCamera(36, 1, 0.1, 2000)

  // How big it all is
  const all = [...g.nodes.values()]
  const edge = (f: (n: Node) => number, pick: (...v: number[]) => number) => pick(...all.map(f))
  const left = edge((n) => n.x - n.w / 2, Math.min), right = edge((n) => n.x + n.w / 2, Math.max)
  const top = edge((n) => n.y + n.h / 2, Math.max), bottom = edge((n) => n.y - n.h / 2, Math.min)
  const back = edge((n) => n.z, Math.max)
  const middle = new Vector3((left + right) / 2, (top + bottom) / 2, back / 4)
  const radius = Math.max(4, (right - left) / 2 + 1.5, back + 1)

  // The projector it stands on
  const floor = new Group()
  floor.position.set(middle.x, bottom - 0.9, back / 4)
  scene.add(floor)
  for (const [r, w, o] of [[1, 0.015, 0.5], [0.92, 0.005, 0.35], [0.62, 0.005, 0.2], [0.31, 0.005, 0.18]]) {
    const ring = new Mesh(new RingGeometry(radius * r, radius * (r + w), 96), glow(o))
    ring.rotation.x = -Math.PI / 2
    floor.add(ring)
  }
  const marks: Vector3[] = []
  for (let i = 0; i < 72; i++) {
    const a = (i / 36) * Math.PI, far = radius * (i % 6 ? 0.965 : 0.99)
    marks.push(new Vector3(Math.cos(a) * radius * 0.945, 0, Math.sin(a) * radius * 0.945), new Vector3(Math.cos(a) * far, 0, Math.sin(a) * far))
  }
  const dial = new LineSegments(new BufferGeometry().setFromPoints(marks), wire(0.6))
  floor.add(dial)

  const label = (cls: string, text = '') => {
    const el = document.createElement('div')
    el.className = cls
    el.textContent = text
    tags.append(el)
    return el
  }

  const hit: Mesh[] = []
  const devices = new Map<string, { node: Node; el: HTMLElement; group: Group; top: Vector3; parts: [Material, number][] }>()
  const square = new PlaneGeometry(0.14, 0.14)
  const used = new Set(g.edges.flatMap((e) => [e.a.port?.id, e.b.port?.id]))
  for (const n of all) {
    const group = new Group()
    group.position.set(n.x, n.y, n.z)
    scene.add(group)
    const shape = n.kind === 'internet' ? new IcosahedronGeometry(n.w / 2, 2) : n.kind === 'ap' ? new CylinderGeometry(0.5, 0.5, 0.2, 28)
      : n.kind === 'camera' ? new CylinderGeometry(0.25, 0.2, 0.8, 18).rotateX(Math.PI / 2) : n.kind === 'pc' ? new BoxGeometry(n.w, n.h, 0.1) : new BoxGeometry(n.w, n.h, n.d)
    const body = new Mesh(shape, glow(n.kind === 'internet' ? 0.05 : n.seen ? 0.05 : 0.13))
    body.userData.node = n.id
    hit.push(body)
    group.add(body, new LineSegments(new EdgesGeometry(shape, n.kind === 'internet' ? 1 : 20), wire(n.kind === 'internet' ? 0.4 : n.seen ? 0.45 : 0.95)))
    const flat = (geo: BufferGeometry, x: number, y: number, z: number, o: number) => {
      const m = new Mesh(geo, glow(o))
      m.position.set(x, y, z)
      group.add(m)
    }
    if (n.kind === 'switch' || n.kind === 'router')
      for (const lit of [true, false]) {
        const ports = (n.kind === 'router' ? n.ports.slice(0, 12) : n.ports).filter((p) => used.has(p.id) === lit)
        const row = new InstancedMesh(square, glow(lit ? 1 : 0.28), ports.length)
        ports.forEach((p, i) => row.setMatrixAt(i, new Matrix4().makeTranslation(...spot(n, p), n.d / 2 + 0.01)))
        group.add(row)
      }
    if (n.kind === 'pc') { flat(new PlaneGeometry(n.w - 0.14, n.h - 0.14), 0, 0, 0.06, 0.3); flat(new BoxGeometry(0.45, 0.04, 0.3), 0, -n.h / 2 - 0.12, 0, 0.5) }
    if (n.kind === 'server' || n.kind === 'nas' || n.kind === 'printer') for (const y of [-0.15, 0.02, 0.19]) flat(new PlaneGeometry(n.w * 0.7, 0.05), 0, y, n.d / 2 + 0.01, 0.55)
    if (n.kind === 'camera') flat(new CircleGeometry(0.14, 20), 0, 0, 0.41, 1)
    if (n.kind === 'ap') for (const r of [0.7, 0.95]) flat(new RingGeometry(r, r + 0.02, 40).rotateX(-Math.PI / 2), 0, 0.12, 0, 0.45)
    const parts = group.children.map((c) => (c as Mesh).material as Material).map((m): [Material, number] => [m, m.opacity])
    devices.set(n.id, { node: n, el: label('holo-tag'), group, parts, top: new Vector3(n.x, n.y + (n.kind === 'ap' ? 0.1 : n.h / 2) + 0.1, n.z) })
  }

  const cables = new Map<string, { edge: Edge; curve: CubicBezierCurve3; tube: Mesh<TubeGeometry, MeshBasicMaterial>; ends: { el: HTMLElement; at: Vector3 }[] }>()
  for (const e of g.edges) {
    const point = ({ node, port }: Edge['a'], up: boolean) => {
      const n = g.nodes.get(node)!
      const [x, y] = spot(n, port)
      const gear = n.kind === 'switch' || n.kind === 'router'
      return { at: new Vector3(n.x + x, n.y + (gear ? y : up ? n.h / 2 : -n.h / 2), n.z + (gear ? n.d / 2 + 0.02 : 0)), out: gear ? 1.1 : 0 }
    }
    const down = g.nodes.get(e.a.node)!.y >= g.nodes.get(e.b.node)!.y
    const p = point(e.a, !down), q = point(e.b, down)
    const dy = q.at.y - p.at.y, side = Math.abs(dy) < 0.8 ? 1 : 0
    const curve = new CubicBezierCurve3(p.at, new Vector3(p.at.x, p.at.y + dy * 0.35 - side, p.at.z + p.out), new Vector3(q.at.x, q.at.y - dy * 0.35 - side, q.at.z + q.out), q.at)
    const tube = new Mesh(new TubeGeometry(curve, 36, 0.03, 5), glow(0.25))
    const wide = new Mesh(new TubeGeometry(curve, 16, 0.16, 4), new MeshBasicMaterial({ visible: false }))
    wide.userData.edge = e
    hit.push(wide)
    scene.add(tube, wide)
    const ends = [[e.a, p.at], [e.b, q.at]].map(([end, at]) => ({ el: label('holo-tag port', g.nodes.get((end as Edge['a']).node)!.kind === 'internet' ? '' : (end as Edge['a']).port?.name ?? ''), at: at as Vector3 }))
    cables.set(e.id, { edge: e, curve, tube, ends })
  }

  const position = new Float32Array(MOST * 3), color = new Float32Array(MOST * 3), size = new Float32Array(MOST)
  const dots = new BufferGeometry()
  dots.setAttribute('position', new BufferAttribute(position, 3))
  dots.setAttribute('color', new BufferAttribute(color, 3))
  dots.setAttribute('size', new BufferAttribute(size, 1))
  const light = new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { scale: { value: 1 } },
    vertexShader: 'attribute float size; attribute vec3 color; varying vec3 c; uniform float scale; void main() { c = color; vec4 m = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * m; gl_PointSize = size * scale / -m.z; }',
    fragmentShader: 'varying vec3 c; void main() { float d = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(mix(c, vec3(1.), smoothstep(.72, 1., 1. - d) * .8), pow(max(0., 1. - d), 2.2)); }',
  })
  const points = new Points(dots, light)
  points.frustumCulled = false
  scene.add(points)
  let bits: { hops: Hop[]; at: number; speed: number; color: Color; size: number }[] = []

  let look: Look | null = null
  let hovered: Edge | null = null
  function paint() {
    if (!look) return
    const { path, focus, only, waiting, down } = look
    const steps = new Set(path.map((h) => h.edge.id))
    const passes = new Set(path.flatMap((h) => [h.edge.a.node, h.edge.b.node]))
    const crowded = all.length > 26
    for (const { edge: e, tube, ends } of cables.values()) {
      const both = [e.a.node, e.b.node]
      const mine = steps.has(e.id), near = !!focus && both.includes(focus)
      tube.material.color.set(both.some((n) => down.has(n)) ? RED : HOLO)
      tube.material.opacity = mine ? 0.6 : both.some((n) => waiting.has(n) || down.has(n)) ? 0.13 : only && !only.has(e.id) ? 0.06 : near ? 0.45 : 0.24
      ends.forEach(({ el }, i) => { el.hidden = !el.textContent || !(mine || e === hovered || (near && both[i] === focus && !crowded)) })
    }
    for (const [id, d] of devices) {
      const off = down.has(id), idle = waiting.has(id), strong = passes.has(id) || id === focus
      const close = !!focus && g.edges.some((e) => (e.a.node === focus && e.b.node === id) || (e.b.node === focus && e.a.node === id))
      const f = off ? 0.5 : idle ? 0.35 : strong ? 1.15 : close ? 0.85 : 0.55
      for (const [m, o] of d.parts) { m.opacity = Math.min(1, o * f); (m as MeshBasicMaterial).color.set(off ? RED : HOLO) }
      const gear = d.node.kind === 'switch' || d.node.kind === 'router' || d.node.kind === 'internet'
      d.el.hidden = crowded && !strong && !close && !gear
      d.el.className = `holo-tag ${off ? 'off' : strong || close ? '' : 'dim'}`
      const small = document.createElement('small')
      small.textContent = look.note(d.node)
      d.el.replaceChildren(d.node.name, small)
    }
  }
  function send() {
    if (!look) return
    bits = []
    const run = (hops: Hop[], n: number, c: Color, s: number, speed: number) => {
      for (let i = 0; i < n && bits.length < MOST; i++) bits.push({ hops, at: ((i + Math.random() * 0.5) / n) * hops.length, speed, color: c, size: s })
    }
    if (look.path.length) {
      const c = new Color(look.pathColor)
      const home = [...look.path].reverse().map((h) => ({ edge: h.edge, reverse: !h.reverse }))
      run(look.path, look.path.length * 4, c, 0.52, 0.5)
      run(home, look.path.length * 2, c, 0.34, 0.5)
    }
    // Data that was measured at the last check, each way by itself
    for (const e of g.edges) {
      if (look.only && !look.only.has(e.id)) continue
      const c = new Color(look.color(e))
      for (const [v, reverse] of [[e.there, false], [e.back, true]] as const) if (v && v > 0.005) run([{ edge: e, reverse }], Math.min(10, 1 + Math.round(Math.log2(1 + v))), c, 0.26, 0.38)
    }
    dots.setDrawRange(0, bits.length)
  }

  // Looking around
  const view = { a: 0.1, b: 0.17, r: 1 }
  let W = 1, H = 1, far = 20, sway = still ? -1 : 0
  const home = () => { Object.assign(view, { a: 0.1, b: 0.17, r: 1 }); if (sway >= 0 || !still) sway = 0 }
  const resize = () => {
    W = host.clientWidth || 1
    H = host.clientHeight || 1
    renderer.setSize(W, H)
    camera.aspect = W / H
    camera.updateProjectionMatrix()
    const t = Math.tan((camera.fov * Math.PI) / 360)
    far = Math.max(((top - bottom) / 2 + 1.7) / t, ((right - left) / 2 + 0.9) / (t * camera.aspect)) + back / 2 + 1
    light.uniforms.scale.value = (H * renderer.getPixelRatio()) / (2 * t)
  }
  const sizes = new ResizeObserver(resize)
  sizes.observe(host)
  resize()
  const fingers = new Map<number, PointerEvent>()
  let moved = 0, pinch = 0
  const ray = new Raycaster()
  const under = (e: PointerEvent) => {
    const b = host.getBoundingClientRect()
    ray.setFromCamera(new Vector2(((e.clientX - b.left) / W) * 2 - 1, 1 - ((e.clientY - b.top) / H) * 2), camera)
    const found = ray.intersectObjects(hit).map((h) => h.object.userData as { node?: string; edge?: Edge })
    return found.find((u) => u.node) ?? found[0]
  }
  const point = (u: { edge?: Edge } | undefined, e: PointerEvent) => {
    const next = u?.edge ?? null
    if (next !== hovered) { hovered = next; paint() }
    const b = host.getBoundingClientRect()
    on.hover(next, Math.min(e.clientX - b.left + 14, W - 270), Math.min(e.clientY - b.top + 14, H - 90))
  }
  const zoom = (f: number) => { view.r = Math.max(0.15, Math.min(1.8, view.r * f)) }
  const canvas = renderer.domElement
  canvas.onpointerdown = (e) => { fingers.set(e.pointerId, e); moved = 0; sway = -1; canvas.setPointerCapture(e.pointerId) }
  canvas.onpointermove = (e) => {
    const old = fingers.get(e.pointerId)
    if (!old) { const u = under(e); canvas.style.cursor = u ? 'pointer' : 'grab'; return point(u, e) }
    moved += Math.abs(e.clientX - old.clientX) + Math.abs(e.clientY - old.clientY)
    if (fingers.size === 1) { view.a -= (e.clientX - old.clientX) * 0.006; view.b = Math.max(-0.12, Math.min(1.35, view.b + (e.clientY - old.clientY) * 0.005)) }
    fingers.set(e.pointerId, e)
    if (fingers.size === 2) {
      const [p, q] = [...fingers.values()]
      const d = Math.hypot(p.clientX - q.clientX, p.clientY - q.clientY)
      if (pinch) zoom(pinch / d)
      pinch = d
    }
  }
  canvas.onpointerup = canvas.onpointercancel = (e) => {
    if (!fingers.delete(e.pointerId)) return
    pinch = 0
    if (e.type === 'pointerup' && moved < 8) { const u = under(e); if (u?.node) on.pick(u.node); point(u, e) }
  }
  canvas.onpointerleave = (e) => point(undefined, e)
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); sway = -1; zoom(Math.exp(e.deltaY * 0.001)) }, { passive: false })

  let running = !still, frame = 0, last = performance.now()
  const v = new Vector3()
  const put = (el: HTMLElement, at: Vector3, lift: string) => {
    v.copy(at).project(camera)
    el.style.transform = `translate(${(((v.x + 1) / 2) * W).toFixed(1)}px, ${(((1 - v.y) / 2) * H).toFixed(1)}px) translate(-50%, ${lift})`
  }
  const globes = all.filter((n) => n.kind === 'internet').map((n) => devices.get(n.id)!.group)
  function draw(now: number) {
    const dt = running ? Math.max(0, Math.min(0.05, (now - last) / 1000)) : 0
    last = now
    if (sway >= 0) { sway += dt; view.a = 0.1 + 0.22 * Math.sin(sway * 0.25) }
    dial.rotation.y += dt * 0.12
    for (const x of globes) x.rotation.y += dt * 0.3
    const r = far * view.r
    camera.position.set(middle.x + r * Math.sin(view.a) * Math.cos(view.b), middle.y + r * Math.sin(view.b), middle.z + r * Math.cos(view.a) * Math.cos(view.b))
    camera.lookAt(middle)
    bits.forEach((b, i) => {
      b.at = (b.at + dt * b.speed) % b.hops.length
      const h = b.hops[Math.floor(b.at)], f = b.at % 1
      cables.get(h.edge.id)!.curve.getPoint(h.reverse ? 1 - f : f, v)
      v.toArray(position, i * 3)
      b.color.toArray(color, i * 3)
      size[i] = b.size
    })
    for (const name of ['position', 'color', 'size']) dots.attributes[name].needsUpdate = true
    renderer.render(scene, camera)
    for (const d of devices.values()) if (!d.el.hidden) put(d.el, d.top, '-100%')
    for (const c of cables.values()) for (const x of c.ends) if (!x.el.hidden) put(x.el, x.at, '-50%')
    frame = requestAnimationFrame(draw)
  }
  frame = requestAnimationFrame(draw)

  return {
    show: (next) => { look = next; paint(); send() },
    reset: home,
    run: (on) => { running = on },
    stop: () => {
      cancelAnimationFrame(frame)
      sizes.disconnect()
      scene.traverse((o) => { const m = o as Mesh; m.geometry?.dispose(); (m.material as Material | undefined)?.dispose() })
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
      tags.remove()
    },
  }
}
