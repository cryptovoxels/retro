import { inkPlane, packInk, paint } from './mop-wall'
import type Parcel from '../parcel'

const pixels = 512 // per meter
const layer = 0.003
const mopScale = 0.85

function bottle(scene: BABYLON.Scene) {
  // Radius and height in mm, from the recessed base to the felt.
  const profile = [
    [0, 2],
    [16, 2],
    [18, 0],
    [21, 0],
    [22, 2],
    [22, 6],
    [21, 7],
    [22, 9],
    [22, 88],
    [21, 92],
    [18, 96],
    [17, 98],
    [17, 102],
    [19, 103],
    [19, 113],
    [18, 114],
    [18, 117],
    [16, 117],
    [16, 123],
    [15, 125],
    [0, 125],
  ]
  const shape = profile.map(([r, h]) => new BABYLON.Vector3(r / 1000, h / 1000, 0))
  const mesh = BABYLON.MeshBuilder.CreateLathe('mop', { shape, tessellation: 32 }, scene)
  const verts = mesh.getVerticesData(BABYLON.VertexBuffer.PositionKind)!
  for (let i = 0; i < verts.length; i += 3) {
    if (verts[i + 1] < 0.1175) continue
    const wear = 1 + 0.06 * Math.sin(verts[i] * 720 + verts[i + 2] * 950)
    verts[i] *= wear
    verts[i + 2] *= wear
  }
  mesh.setVerticesData(BABYLON.VertexBuffer.PositionKind, verts)
  mesh.isPickable = false
  mesh.rotation.x = Math.PI / 2
  mesh.scaling.setAll(mopScale)
  const mat = new BABYLON.StandardMaterial('mop', scene)
  const label = new BABYLON.DynamicTexture('mop-label', 512, scene, true)
  const ctx = label.getContext() as CanvasRenderingContext2D
  const band = (x: number, w: number, color: string) => {
    ctx.fillStyle = color
    ctx.fillRect(x, 0, w, 512)
  }
  const ink = '#101015'
  const paper = '#eeeadd'
  const lime = '#ceff42'
  band(0, 512, ink)
  band(49, 9, '#46454b')
  band(74, 12, lime)
  band(97, 293, '#333238')
  band(122, 193, paper)
  band(302, 13, lime)
  band(435, 15, paper)
  for (let y = 0; y < 512; y += 8) {
    ctx.fillStyle = '#434349'
    ctx.fillRect(398, y, 29, 3)
  }
  ctx.setTransform(-1, 0, 0, -1, 424, 384)
  for (const y of [-256, 0, 256]) {
    ctx.fillStyle = ink
    ctx.font = 'italic 900 86px Arial'
    ctx.fillText('MOP', 132, y + 146, 155)
    ctx.font = 'bold 17px monospace'
    ctx.fillText('VOXELS / 27 MM', 138, y + 172, 150)
  }
  ctx.resetTransform()
  // Ink creeps back from the felt over the collar and label.
  ctx.fillStyle = '#060609'
  for (let i = 0; i < 180; i++) {
    const y = Math.random() * 512
    const length = i < 6 ? 100 + Math.random() * 115 : Math.random() * 25
    const w = 2 + Math.random() * 9
    ctx.fillRect(451 - length, y, length + 12, w)
    ctx.beginPath()
    ctx.arc(451 - length, y + w / 2, w * 0.75, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillRect(270 + Math.random() * 160, y, w * 0.4, w * 0.35)
  }
  for (let i = 0; i < 1200; i++) {
    ctx.fillStyle = i % 2 ? '#09090c' : '#35353a'
    ctx.fillRect(450 + Math.random() * 62, Math.random() * 512, 1 + Math.random() * 3, 2)
  }
  const shade = ctx.createLinearGradient(0, 0, 0, 512)
  shade.addColorStop(0, 'rgba(0,0,0,0.45)')
  shade.addColorStop(0.25, 'transparent')
  shade.addColorStop(0.32, 'rgba(255,255,255,0.18)')
  shade.addColorStop(0.38, 'transparent')
  shade.addColorStop(1, 'rgba(0,0,0,0.45)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, 512, 512)
  label.update(false)
  mat.disableLighting = true
  mat.emissiveTexture = label
  mesh.material = mat
  return mesh
}

function roller(scene: BABYLON.Scene) {
  const grip = BABYLON.MeshBuilder.CreateCylinder('roller', { height: 0.13, diameter: 0.037 }, scene)
  grip.rotation.x = Math.PI / 2
  const axle = BABYLON.MeshBuilder.CreateTube(
    'frame',
    {
      path: [
        [0, 0.06],
        [0, 0.1],
        [0.215, 0.133],
        [0.215, 0.215],
        [0, 0.215],
      ].map(([x, y]) => new BABYLON.Vector3(x, y, 0)),
      radius: 0.005,
      tessellation: 8,
    },
    scene,
  )
  const sleeve = BABYLON.MeshBuilder.CreateCylinder('sleeve', { height: 0.4, diameter: 0.09 }, scene)
  sleeve.position.y = 0.215
  sleeve.rotation.z = Math.PI / 2
  for (const [mesh, color] of [
    [grip, '#38373e'],
    [axle, '#aab0b8'],
    [sleeve, '#e8e4d7'],
  ] as const) {
    if (mesh !== grip) mesh.parent = mesh === sleeve ? axle : grip
    mesh.isPickable = false
    const mat = new BABYLON.StandardMaterial(mesh.name, scene)
    mat.diffuseColor = BABYLON.Color3.FromHexString(color)
    mat.emissiveColor = mat.diffuseColor.scale(0.35)
    mesh.material = mat
  }
  const pole = BABYLON.MeshBuilder.CreateCylinder('pole', { height: 1, diameter: 0.016, tessellation: 12 }, scene)
  pole.parent = grip
  pole.isPickable = false
  pole.material = axle.material
  const stamp = document.createElement('canvas')
  stamp.width = Math.round(0.4 * pixels)
  stamp.height = 8
  const ctx = stamp.getContext('2d')!
  ctx.fillStyle = paint
  for (let i = 0; i < stamp.width; i++) {
    ctx.globalAlpha = 0.88 + Math.random() * 0.12
    ctx.fillRect(i, 0, 1, stamp.height)
  }
  return { grip, pole, axle, stamp, axis: BABYLON.Vector3.Zero() }
}

export default class XRMop {
  private body: BABYLON.Mesh
  private roller?: ReturnType<typeof roller>
  private buff = false
  private controller?: BABYLON.AbstractMesh
  private ready = false
  private missed = 0
  private normal = BABYLON.Vector3.Zero()
  private runs: { x: number; y: number; start: number; speed: number; width: number }[] = []
  private pool = 0
  private threshold = 0.1
  private left = pixels * 2
  private top = pixels * 2
  private bottom = 0
  private edge = 0
  private sent = 0
  private dirty = false
  private preview = document.createElement('canvas')
  private texture: BABYLON.DynamicTexture
  private plane: BABYLON.Mesh
  private x = -1
  private y = 0

  constructor(
    private parcel: Parcel,
    private right: BABYLON.WebXRInputSource,
  ) {
    const scene = parcel.scene
    this.body = bottle(scene)
    this.body.parent = right.pointer
    const { plane, texture } = inkPlane(scene, pixels * 2)
    this.texture = texture
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    ctx.lineCap = 'round'
    this.texture.update()
    this.plane = plane
    plane.scaling.set(2, 2, 1)
    this.plane.isVisible = false
    this.preview.width = this.preview.height = 128
    this.preview.getContext('2d', { willReadFrequently: true })!.imageSmoothingQuality = 'high'
  }

  get marked() {
    return this.plane.isVisible && this.bottom > this.top
  }

  get flow() {
    const trigger = this.right.motionController?.getMainComponent()
    const value = trigger?.value || 0
    if (value >= (this.x < 0 ? 0.03 : 0.01)) return value
    return trigger?.pressed ? 1 : 0
  }

  // Crop empty space without moving any ink on the wall.
  image(canvas = document.createElement('canvas')) {
    const w = this.edge - this.left
    const h = this.bottom - this.top
    if (canvas !== this.preview) {
      canvas.width = w
      canvas.height = h
    }
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(this.texture.getContext().canvas as HTMLCanvasElement, this.left, this.top, w, h, 0, 0, canvas.width, canvas.height)
    const dx = (this.left + w / 2) / pixels - this.plane.scaling.x / 2
    const dy = 1 - (this.top + h / 2) / pixels
    const p = this.plane.position.subtract(this.parcel.transform.position)
    p.addInPlaceFromFloats(-this.normal.z * dx, dy, this.normal.x * dx)
    return { canvas, pose: [p.x, p.y, p.z, this.plane.rotation.y, w / pixels, h / pixels] }
  }

  broadcast() {
    const { id, grid, localOnly } = this.parcel
    if (localOnly || typeof id !== 'number' || !grid.isOpen || !this.marked) return
    const now = performance.now()
    if (this.sent && now - this.sent < (this.dirty ? 200 : 4000)) return
    const { canvas, pose } = this.image(this.preview)
    grid.patchParcelState(id, { __mop: { pose, ink: packInk(canvas, this.buff), buff: this.buff } })
    this.dirty = false
    this.sent = now
  }

  private endPreview() {
    if (this.sent) this.parcel.grid.patchParcelState(this.parcel.id as number, { __mop: { ink: '' } })
    this.sent = 0
  }

  stop() {
    this.ready = false
    this.x = -1
    this.pool = 0
  }

  hide() {
    this.body.isVisible = false
    this.roller?.grip.setEnabled(false)
    this.controller?.setEnabled(true)
    this.controller = undefined
  }

  clear() {
    this.stop()
    this.buff = false
    this.threshold = 0.1
    this.endPreview()
    this.left = this.top = pixels * 2
    this.edge = this.bottom = 0
    this.runs.length = 0
    this.plane.isVisible = false
    if (this.plane.scaling.x > 2) {
      this.resize(2)
      this.texture.update()
    } else this.texture.getContext().clearRect(0, 0, pixels * 2, pixels * 2)
  }

  private resize(width: number) {
    this.plane.scaling.x = width
    this.texture.scaleTo(width * pixels, pixels * 2)
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    ctx.lineCap = 'round'
  }

  // Keep small tags cheap. Add two meters on the side the writer reaches first.
  private expand(left: boolean) {
    const copy = document.createElement('canvas')
    copy.width = copy.height = pixels * 2
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    copy.getContext('2d')!.drawImage(ctx.canvas, 0, 0)
    this.resize(4)
    const shift = left ? pixels * 2 : 0
    ctx.drawImage(copy, shift, 0)
    const side = left ? -1 : 1
    this.plane.position.addInPlaceFromFloats(-this.normal.z * side, 0, this.normal.x * side)
    this.left += shift
    this.edge += shift
    if (this.x >= 0) this.x += shift
    for (const run of this.runs) run.x += shift
    return shift
  }

  dispose() {
    this.endPreview()
    this.hide()
    this.body.dispose(false, true)
    this.roller?.grip.dispose(false, true)
    this.plane.dispose(false, true)
  }

  tick(hit: BABYLON.PickingInfo | null, ray: BABYLON.Ray, rolling = false) {
    const mc = this.right.motionController
    if (!this.controller && mc?.rootMesh?.isEnabled()) {
      this.controller = mc.rootMesh
      this.controller.setEnabled(false)
    }
    const flow = this.flow
    if (!flow) this.ready = true
    const dt = Math.min(50, this.plane.getEngine().getDeltaTime() || 16) / 1000
    // Hold the tip through a brief ray miss, never through glass or a release.
    if (flow && this.x >= 0 && hit && !hit.hit && (this.missed += dt) < 0.05) return
    // Let the hand drift back during a stroke without lifting the tip.
    const length = flow && this.x >= 0 ? 1.7 : 1.5
    const distance = hit?.hit ? hit.distance : ray.length
    const gap = Math.max(0, distance - length)
    const reach = gap ? BABYLON.Scalar.SmoothStep(length, rolling ? 0.42 : 0.12, gap / 0.2) : distance
    this.body.isVisible = !rolling
    if (rolling) {
      if (!this.roller) {
        this.roller = roller(this.parcel.scene)
        this.roller.grip.parent = this.right.pointer
      }
      const { grip, pole, axle } = this.roller
      const extension = Math.max(0, reach - 0.325)
      grip.position.z = reach - 0.26 - extension
      pole.scaling.y = extension + 0.01
      pole.position.y = 0.06 + extension / 2
      axle.position.y = extension
    } else {
      this.body.scaling.x = mopScale * (1 - flow * 0.07)
      this.body.position.z = reach - 0.125 * mopScale
    }
    this.roller?.grip.setEnabled(rolling)

    const writing = hit?.hit && this.ready && flow && this.write(hit, ray.direction, gap, flow, dt, rolling)
    this.missed = 0
    if (!writing) {
      this.x = -1
      this.pool = 0
      if (!this.runs.length) return
    }
    for (let i = this.runs.length - 1; i >= 0; i--) {
      const run = this.runs[i]
      const y = run.y + run.speed * dt
      const x = run.x + Math.sin(y * 0.17 + run.start) * (y - run.y) * 0.08
      const root = Math.max(0, 1 - (y - run.start) / 20)
      const bead = Math.max(0, 1 - run.speed / 16)
      this.line(run.x, run.y, x, y, run.width * (0.75 + root + bead * bead))
      this.bottom = Math.min(pixels * 2, Math.max(this.bottom, Math.ceil(y + 6)))
      run.x = x
      run.y = y
      run.speed -= 55 * dt
      if (run.speed <= 0 || y >= pixels * 2) {
        this.runs.splice(i, 1)
      }
    }
    this.dirty = true
    this.texture.update()
  }

  private line(x: number, y: number, endX: number, endY: number, width: number) {
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    ctx.lineWidth = width * mopScale
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(endX, endY)
    ctx.stroke()
  }

  private roll(x: number, y: number, flow: number, start: boolean) {
    const { axis, stamp } = this.roller!
    const dx = x - this.x
    const dy = y - this.y
    const distance = Math.hypot(dx, dy)
    if (!start && distance < 1) return
    this.runs.length = 0
    this.buff = true
    this.right.pointer.getDirectionToRef(BABYLON.Axis.X, axis)
    const angle = Math.atan2(-axis.y, axis.z * this.normal.x - axis.x * this.normal.z)
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    // Deposit by distance across the footprint. Pausing adds no extra coats.
    const passes = start ? 0.75 : Math.abs(dy * c - dx * s) / stamp.height + Math.abs(dx * c + dy * s) / stamp.width
    const steps = Math.ceil(distance / 2) || 1
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    ctx.globalAlpha = 1 - (1 - 0.96 * flow) ** (passes / steps)
    for (let i = 1; i <= steps; i++) {
      ctx.setTransform(c, s, -s, c, this.x + (dx * i) / steps, this.y + (dy * i) / steps)
      ctx.drawImage(stamp, -stamp.width / 2, -stamp.height / 2)
    }
    ctx.resetTransform()
    ctx.globalAlpha = 1
    this.x = x
    this.y = y
  }

  private write(hit: BABYLON.PickingInfo, direction: BABYLON.Vector3, gap: number, flow: number, dt: number, rolling: boolean) {
    const point = hit.pickedPoint!
    const n = this.plane.isVisible ? this.normal : hit.getNormal(true, false)
    if (!n || Math.abs(n.y) > 0.01) return false
    const facing = -BABYLON.Vector3.Dot(direction, n)
    if (facing < 0.25) return false
    // The tilted felt rim can touch the paint before the center ray reaches the wall.
    if (gap > layer && (rolling || gap * facing > layer + 0.016 * mopScale * Math.sqrt(Math.max(0, 1 - facing * facing)))) return false
    if (!this.plane.isVisible) {
      this.normal.copyFrom(n)
      this.plane.rotation.y = Math.atan2(-n.x, -n.z)
      this.plane.position.copyFrom(n).scaleInPlace(layer).addInPlace(point)
      this.plane.isVisible = true
    }
    const center = this.plane.position
    const dx = point.x - center.x
    const dz = point.z - center.z
    if (Math.abs(dx * n.x + dz * n.z) > 0.01) return false
    let x = pixels * (this.plane.scaling.x / 2 + (dz - gap * direction.z) * n.x - (dx - gap * direction.x) * n.z)
    const y = pixels * (1 + center.y - point.y + gap * direction.y)
    if (y < 0 || y > pixels * 2) return false
    const pad = rolling ? 106 : 24
    if (this.plane.scaling.x === 2 && (x < pad || x > pixels * 2 - pad) && Math.abs(x - pixels) <= pixels * 3) x += this.expand(x < pad)
    if (x < 0 || x > pixels * this.plane.scaling.x) return false
    const start = this.x < 0 || (this.missed > 0 && Math.hypot(x - this.x, y - this.y) > pixels * 0.25)
    if (start) {
      this.pool = 0
      this.x = x
      this.y = y
      try {
        void this.right.motionController?.pulse(0.18, 22).catch(() => {})
      } catch {}
    }
    this.left = Math.max(0, Math.min(this.left, Math.floor(x - pad)))
    this.top = Math.max(0, Math.min(this.top, Math.floor(y - pad)))
    this.edge = Math.min(pixels * this.plane.scaling.x, Math.max(this.edge, Math.ceil(x + pad)))
    this.bottom = Math.min(pixels * 2, Math.max(this.bottom, Math.ceil(y + pad)))
    if (rolling) {
      this.roll(x, y, flow, start)
      return true
    }
    const distance = Math.hypot(x - this.x, y - this.y)
    const speed = distance / (pixels * dt)
    const wet = Math.min(1, Math.max(flow / 0.85, (Math.sqrt(flow) * 1.7) / (1 + Math.min(speed, 4) * 0.22)))
    const width = 11 + wet * 9 + Math.min(7, this.pool * 50)
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    ctx.globalAlpha = wet * wet
    this.line(this.x, this.y, x, y, width)
    if (distance > 1) {
      // Drag the same fibers along the stroke. A heavy squeeze fills the gaps.
      ctx.lineCap = 'butt'
      ctx.globalAlpha = Math.sqrt(wet)
      for (let i = -3; i <= 3; i++) {
        if (wet === 1 && Math.abs(i) < 3) continue
        const offset = (i * (width + 2) * mopScale) / (6 * distance)
        const u = (y - this.y) * offset
        const v = (this.x - x) * offset
        this.line(this.x + u, this.y + v, x + u, y + v, 0.4 + Math.random() * 2)
      }
      ctx.lineCap = 'round'
      const flecks = distance * 0.45
      for (let i = Math.random(); i < flecks; i++) {
        const t = i / flecks
        const edge = (Math.random() < 0.5 ? -1 : 1) * mopScale * (width / 2 + Math.random() ** 5 * (1 + flow ** 3 * 7))
        const u = this.x + (x - this.x) * t + ((y - this.y) * edge) / distance
        const v = this.y + (y - this.y) * t - ((x - this.x) * edge) / distance
        this.line(u, v, u, v + Math.random() * 1.5, 0.5 + Math.random() * 1.6)
      }
    }
    ctx.globalAlpha = 1
    // A hard squeeze feeds runs by distance even on a fast vertical stroke.
    const pool = flow ** 1.6 * (dt / (1 + speed * 1.5) + (Math.abs(x - this.x) * 0.002) / (1 + speed * 0.5))
    this.pool += Math.max(pool, distance * 0.001 * flow ** 4)
    if (this.pool >= this.threshold) {
      const last = this.runs.find((run) => Math.abs(run.x - x) < 7 && Math.abs(run.start - y) < 9)
      if (last) last.speed = Math.max(last.speed, 115 * flow)
      else if (this.runs.length < 24) {
        const size = Math.sqrt(flow) * (0.3 + Math.random() * 0.7)
        if (size > 0.65 && this.runs.length < 23) this.runs.push({ x: x - 7, start: y, y, width: 1.6, speed: 32 + Math.random() * 45 })
        this.runs.push({ x: x + Math.random() * 6, start: y, y: y + 5, width: 1.4 + size * 5, speed: 25 + size * 140 })
      }
      this.pool = 0
      this.threshold = 0.07 + Math.random() * 0.1
    }
    this.x = x
    this.y = y
    return true
  }
}
