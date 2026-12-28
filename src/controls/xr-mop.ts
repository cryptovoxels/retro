import { inkPlane, packInk } from './mop-wall'
import type Parcel from '../parcel'

const pixels = 512 // per meter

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
    [15, 98],
    [15, 102],
    [17, 103],
    [17, 113],
    [15, 114],
    [15, 117],
    [13, 117],
    [13, 123],
    [12, 125],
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
    ctx.fillText('VOXELS / 26 MM', 138, y + 172, 150)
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

export default class XRMop {
  private body: BABYLON.Mesh
  private controller?: BABYLON.AbstractMesh
  private ready = false
  private normal = BABYLON.Vector3.Zero()
  private runs: { x: number; y: number; start: number; speed: number; width: number }[] = []
  private pool = 0
  private threshold = 0.18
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
    this.preview.getContext('2d', { willReadFrequently: true })
  }

  get marked() {
    return this.plane.isVisible && this.bottom > this.top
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
    const dx = (this.left + w / 2) / pixels - 1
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
    grid.patchParcelState(id, { __mop: { pose, ink: packInk(canvas) } })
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
    this.controller?.setEnabled(true)
    this.controller = undefined
  }

  clear() {
    this.stop()
    this.threshold = 0.18
    this.endPreview()
    this.left = this.top = pixels * 2
    this.edge = this.bottom = 0
    this.runs.length = 0
    this.plane.isVisible = false
    this.texture.getContext().clearRect(0, 0, pixels * 2, pixels * 2)
  }

  dispose() {
    this.endPreview()
    this.hide()
    this.body.dispose(false, true)
    this.plane.dispose(false, true)
  }

  tick(hit: BABYLON.PickingInfo | null, ray: BABYLON.Ray) {
    const mc = this.right.motionController
    if (!this.controller && mc?.rootMesh?.isEnabled()) {
      this.controller = mc.rootMesh
      this.controller.setEnabled(false)
    }
    const flow = mc?.getMainComponent()?.value || 0
    if (flow < 0.03) this.ready = true
    const touching = hit?.hit && hit.distance <= ray.length
    this.body.isVisible = true
    this.body.scaling.x = 1 - flow * 0.07
    this.body.position.z = touching ? hit.distance - 0.125 : ray.length - 0.125

    const dt = Math.min(50, this.plane.getEngine().getDeltaTime() || 16) / 1000
    const writing = touching && this.ready && flow >= 0.03 && this.write(hit, ray.direction, flow, dt)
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
    ctx.lineWidth = width
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(endX, endY)
    ctx.stroke()
  }

  private write(hit: BABYLON.PickingInfo, direction: BABYLON.Vector3, flow: number, dt: number) {
    const point = hit.pickedPoint!
    if (!this.plane.isVisible) {
      const normal = hit.getNormal(true, false)
      if (!normal || Math.abs(normal.y) > 0.01) return false
      this.normal.copyFrom(normal)
      this.plane.rotation.y = Math.atan2(-normal.x, -normal.z)
      this.plane.position.copyFrom(normal).scaleInPlace(0.003).addInPlace(point)
      this.plane.isVisible = true
    }
    const n = this.normal
    const center = this.plane.position
    const dx = point.x - center.x
    const dz = point.z - center.z
    const x = pixels * (1 + dz * n.x - dx * n.z)
    const y = pixels * (1 + center.y - point.y)
    if (Math.abs(dx * n.x + dz * n.z) > 0.01 || BABYLON.Vector3.Dot(direction, n) > -0.25 || x < 0 || y < 0 || x > pixels * 2 || y > pixels * 2) return false
    if (this.x < 0) {
      this.x = x
      this.y = y
      try {
        void this.right.motionController?.pulse(0.18, 22).catch(() => {})
      } catch {}
    }
    const distance = Math.hypot(x - this.x, y - this.y)
    this.left = Math.max(0, Math.min(this.left, Math.floor(x - 24)))
    this.top = Math.max(0, Math.min(this.top, Math.floor(y - 24)))
    this.edge = Math.min(pixels * 2, Math.max(this.edge, Math.ceil(x + 24)))
    this.bottom = Math.min(pixels * 2, Math.max(this.bottom, Math.ceil(y + 24)))
    const speed = distance / (pixels * dt)
    const wet = Math.min(1, (flow * 1.7) / (1 + speed * 0.4))
    const width = 9 + wet * 7 + Math.min(6, this.pool * 40)
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    ctx.globalAlpha = wet * wet
    this.line(this.x, this.y, x, y, width)
    if (distance > 1) {
      // Drag the same fibers along the stroke. A heavy squeeze fills the gaps.
      ctx.lineCap = 'butt'
      ctx.globalAlpha = Math.sqrt(wet)
      for (let i = -3; i <= 3; i++) {
        if (wet === 1 && Math.abs(i) < 3) continue
        const offset = (i * (width + 2)) / (6 * distance)
        const u = (y - this.y) * offset
        const v = (this.x - x) * offset
        this.line(this.x + u, this.y + v, x + u, y + v, 0.4 + Math.random() * 2)
      }
      ctx.lineCap = 'round'
      const flecks = distance * 0.45
      for (let i = Math.random(); i < flecks; i++) {
        const t = i / flecks
        const edge = (Math.random() < 0.5 ? -1 : 1) * (width / 2 + Math.random() ** 5 * (1 + flow ** 3 * 7))
        const u = this.x + (x - this.x) * t + ((y - this.y) * edge) / distance
        const v = this.y + (y - this.y) * t - ((x - this.x) * edge) / distance
        this.line(u, v, u, v + Math.random() * 1.5, 0.5 + Math.random() * 1.6)
      }
    }
    ctx.globalAlpha = 1
    // A sideways pass leaves a wet lower edge. A pause feeds a single run.
    this.pool += flow ** 2.5 * (dt / (1 + speed * 4) + (Math.abs(x - this.x) * 0.002) / (1 + speed))
    if (this.pool >= this.threshold) {
      const last = this.runs.find((run) => Math.abs(run.x - x) < 7 && Math.abs(run.start - y) < 9)
      if (last) last.speed = Math.max(last.speed, 85 * flow)
      else if (this.runs.length < 16) {
        const size = flow * (0.3 + Math.random() * 0.7)
        if (size > 0.65 && this.runs.length < 15) this.runs.push({ x: x - 7, start: y, y, width: 1.4, speed: 32 + Math.random() * 35 })
        this.runs.push({ x: x + Math.random() * 6, start: y, y: y + 5, width: 1 + size * 4, speed: 22 + size * 110 })
      }
      this.pool = 0
      this.threshold = 0.14 + Math.random() * 0.1
    }
    this.x = x
    this.y = y
    return true
  }
}
