import type Parcel from '../parcel'
import { uploadMedia } from '../../common/helpers/upload-media'
import { VoxelSize } from '../../common/voxels/constants'
import BuildTray from './build-tray'
import XRArt, { type ArtEdit, pickArt } from './xr-art'
import XRMop from './xr-mop'
import type Feature from '../features/feature'
import { blockUV, wristSticker } from '../utils'
import { runGrid } from '../mono-pool'

type Cell = [number, number, number]
type Stroke = { cells: Cell[]; block: number }

export default class XRBuild {
  readonly tray: BuildTray
  private ray = new BABYLON.Ray(BABYLON.Vector3.Zero(), BABYLON.Vector3.Forward())
  private beam: BABYLON.Mesh
  private ghost: BABYLON.Mesh
  private copies: BABYLON.InstancedMesh[] = []
  private history: (Stroke | ArtEdit)[] = []
  private art?: XRArt
  private mop?: XRMop
  private sticker?: BABYLON.Mesh
  private armed = false
  private jumping = false
  private target?: Feature
  private saving = false
  private pending: BABYLON.AbstractMesh[] = []
  private surface?: BABYLON.Mesh
  private origin = BABYLON.Vector3.Zero()
  private anchor = BABYLON.Vector3.Zero()
  private start: Cell = [0, 0, 0]
  private cells: Cell[] = []
  private sample = 0
  private plane: 'x' | 'z' = 'z'
  private axis: 'x' | 'y' | 'z' | null = null
  private steps = 0
  private snap = 0
  private drawing = false
  private valid = false
  private hint = ''

  constructor(
    scene: BABYLON.Scene,
    readonly parcel: Parcel,
    private left: BABYLON.WebXRInputSource,
    private right: BABYLON.WebXRInputSource,
  ) {
    this.tray = new BuildTray(scene, parcel)
    const line = new BABYLON.StandardMaterial('build-ray', scene)
    line.disableLighting = true
    line.emissiveColor = BABYLON.Color3.White()
    this.beam = BABYLON.MeshBuilder.CreateBox('build-ray', { width: 0.003, height: 0.003, depth: 1 }, scene)
    this.beam.material = line
    this.beam.isPickable = false
    const mat = new BABYLON.StandardMaterial('build-ghost', scene)
    mat.disableLighting = true
    mat.backFaceCulling = true
    this.ghost = BABYLON.MeshBuilder.CreateBox('build-ghost', { size: VoxelSize - 0.018 }, scene)
    this.ghost.material = mat
    this.ghost.isPickable = false
    this.material()
    this.menu(true)
  }

  private material(mesh = this.ghost) {
    const mat = mesh.material as BABYLON.StandardMaterial
    mat.emissiveColor.copyFrom(BABYLON.Color3.FromHexString(this.tray.color))
    mat.alpha = this.tray.tile === 1 ? 0.38 : mesh === this.ghost ? 0.73 : 1
    mat.diffuseTexture = (this.parcel.voxelMesh?.material as BABYLON.StandardMaterial)?.diffuseTexture || null
    blockUV(mesh, this.tray.tile)
  }

  // Keep new faces visible and targetable until the lighting worker replaces the parcel mesh.
  private showCells(cells: Cell[]) {
    this.surface = this.parcel.voxelMesh
    const scene = this.ghost.getScene()
    const block = BABYLON.MeshBuilder.CreateBox('build-placed', { size: VoxelSize }, scene)
    const mat = new BABYLON.StandardMaterial('build-placed', scene)
    mat.disableLighting = true
    block.material = mat
    this.material(block)
    for (let i = 0; i < cells.length; i++) {
      const mesh = i ? block.createInstance('build-placed') : block
      mesh.isPickable = false
      mesh.position
        .set(...cells[i])
        .scaleInPlace(VoxelSize)
        .addInPlace(this.origin)
      mesh.freezeWorldMatrix()
      this.pending.push(mesh)
    }
  }

  private clearCells(count = this.pending.length) {
    while (count-- > 0 && this.pending.length) {
      const mesh = this.pending.pop()!
      if (mesh instanceof BABYLON.Mesh) mesh.material?.dispose()
      mesh.dispose()
    }
  }

  private feedback(sound: 'build.extend' | 'build.select' | 'build.place') {
    window._audio?.playSound(sound)
    try {
      void this.right.motionController?.pulse(sound === 'build.place' ? 0.55 : 0.22, 28).catch(() => {})
    } catch {}
  }

  menu(open: boolean) {
    this.sticker?.setEnabled(false)
    this.cancel()
    const { mesh } = this.tray
    mesh.setEnabled(open)
    if (open) {
      const camera = mesh.getScene().activeCamera
      if (camera instanceof BABYLON.TargetCamera) {
        mesh.position.copyFrom(camera.getFrontPosition(1))
        mesh.rotationQuaternion = camera.absoluteRotation.clone()
        mesh.computeWorldMatrix(true)
      }
      this.mop?.hide()
      if (!this.saving) this.tray.tag = this.mop?.marked ? 'save tag' : ''
      this.tray.draw()
    } else if (this.tray.tab === 'my NFTs') {
      if (this.tray.selected) this.art = new XRArt(this.parcel, undefined, this.tray.selected)
      this.tray.selected = undefined
      this.tray.tab = 'move art'
    }
    if (!open && this.tray.tab === 'move art') this.hint = 'point at an image or NFT'
  }

  get holding() {
    return !!this.art?.held || this.jumping
  }

  tap() {
    if (!this.sticker?.isEnabled() || this.saving || this.jumping) return
    const distance = BABYLON.Vector3.DistanceSquared(this.ray.origin, this.sticker.absolutePosition)
    // Separate the hands before another tap, including after landing.
    if (distance > 0.12 ** 2) this.armed = true
    if (!this.armed || distance > 0.065 ** 2) return
    this.armed = false
    if ((this.right.motionController?.getMainComponent()?.value || 0) >= 0.03) return
    this.feedback('build.select')
    return this.left
  }

  get paintTool() {
    const { tab } = this.tray
    if ((tab === 'mop' || tab === 'roller') && !this.tray.mesh.isEnabled() && !this.saving && !this.jumping) return tab
  }

  async tagRun(visited: Set<number>) {
    const tab = this.paintTool
    if (!tab || !this.writable()) return
    const id = this.parcel.id
    if (typeof id !== 'number') return
    this.jumping = true
    this.mop?.stop()
    this.hint = ''
    try {
      const wallet = window.user?.wallet?.toLowerCase() || null
      const spot = await runGrid((w) => w.tagSpot(wallet, id, visited))
      if (this.tray.mesh.isDisposed() || !this.writable()) return
      if (!spot) {
        this.hint = 'no other spots to paint'
        return
      }
      if (this.mop?.marked) await this.saveTag(this.mop)
      if (this.mop?.marked || this.tray.mesh.isDisposed()) return
      return { ...spot, tab }
    } catch {
      this.hint = 'Tag Run unavailable - try again'
    } finally {
      this.jumping = false
    }
  }

  cancel() {
    this.armed = false
    this.mop?.stop()
    this.art?.dispose()
    this.art = this.target = undefined
    this.drawing = this.valid = false
    this.cells = []
    this.ghost.isVisible = false
    for (const copy of this.copies) copy.isVisible = false
    this.hint = ''
  }

  private empty(x: number, y: number, z: number) {
    const f = this.parcel.field!
    return x >= 0 && y > 0 && z >= 0 && x < f.shape[0] && y < f.shape[1] && z < f.shape[2] && !f.get(x, y, z)
  }

  private surfaceHit() {
    const { voxelMesh, glassMesh } = this.parcel
    let hit = this.ray.intersectsMesh(voxelMesh!)
    for (const mesh of this.pending) {
      const placed = this.ray.intersectsMesh(mesh)
      if (placed.hit && (!hit.hit || placed.distance < hit.distance)) hit = placed
    }
    if (glassMesh) {
      const glass = this.ray.intersectsMesh(glassMesh)
      if (glass.hit && (!hit.hit || glass.distance < hit.distance)) hit = glass
    }
    return hit
  }

  private aim() {
    const { voxelMesh, field } = this.parcel
    this.sample = 0
    this.valid = false
    this.ghost.isVisible = false
    if (!voxelMesh || !field) return 1
    const hit = this.surfaceHit()
    if (this.tray.tab !== 'blocks') {
      if (this.art) {
        const both = this.left.motionController?.getComponentOfType('squeeze')?.pressed && this.right.motionController?.getComponentOfType('squeeze')?.pressed
        const span = both ? BABYLON.Vector3.Distance(this.left.pointer.absolutePosition, this.right.pointer.absolutePosition) : 0
        const distance = this.art.aim(this.ray, hit, span)
        this.hint = !this.art.valid ? 'outside parcel bounds' : !this.holding ? 'trigger to place NFT' : both ? 'spread hands to resize' : 'both grips to resize\nrelease trigger to place'
        return distance
      }
      const { target, distance } = pickArt(this.parcel, this.ray, hit.hit ? hit.distance + 0.02 : this.ray.length)
      if (this.target !== target) this.hint = target ? 'hold trigger to move' : ''
      this.target = target
      return target || hit.hit ? distance : 1
    }
    const point = hit.pickedPoint
    const n = hit.getNormal(true, false)
    if (!point || !n || hit.distance > this.ray.length) return 1
    // First cell center relative to the clean parcel mesh, including the floor layer.
    this.origin.copyFrom(voxelMesh.absolutePosition).addInPlaceFromFloats(0.25, 0.75, 0.25)
    const x = Math.round((point.x - this.origin.x) / VoxelSize - n.x / 2)
    const y = Math.round((point.y - this.origin.y) / VoxelSize - n.y / 2)
    const z = Math.round((point.z - this.origin.z) / VoxelSize - n.z / 2)
    if (x < 0 || y < 0 || z < 0 || x >= field.shape[0] || y >= field.shape[1] || z >= field.shape[2]) return hit.distance
    this.sample = field.get(x, y, z)
    this.start[0] = x + Math.round(n.x)
    this.start[1] = y + Math.round(n.y)
    this.start[2] = z + Math.round(n.z)
    if (!this.sample || !this.empty(...this.start)) return hit.distance
    this.anchor.copyFrom(point)
    this.ghost.position
      .set(...this.start)
      .scaleInPlace(VoxelSize)
      .addInPlace(this.origin)
    this.ghost.isVisible = this.valid = true
    return hit.distance
  }

  private stretch() {
    const { direction, origin } = this.ray
    const t = (this.anchor[this.plane] - origin[this.plane]) / direction[this.plane]
    if (!(t > 0 && t <= this.ray.length)) {
      this.cancel()
      return 1
    }
    const side = this.plane === 'z' ? 'x' : 'z'
    const across = (origin[side] + direction[side] * t - this.anchor[side]) / VoxelSize
    const up = (origin.y + direction.y * t - this.anchor.y) / VoxelSize
    if (!this.axis && Math.max(Math.abs(across), Math.abs(up)) > 0.65) this.axis = Math.abs(up) >= Math.abs(across) ? 'y' : side
    const aligned = this.axis === 'y' && this.snap > 0 && Math.abs(up - this.snap) < 0.75
    const steps = aligned ? this.snap : this.axis ? Math.round(this.axis === 'y' ? up : across) : 0
    if (this.steps === steps) return t
    this.steps = steps
    const count = this.cells.length
    this.cells.length = 1
    for (let i = 1; i <= Math.abs(steps); i++) {
      const cell: Cell = [...this.start]
      cell[this.axis === 'x' ? 0 : this.axis === 'y' ? 1 : 2] += i * Math.sign(steps)
      if (!this.empty(...cell)) break
      this.cells.push(cell)
      if (!this.copies[i - 1]) this.copies.push(this.ghost.createInstance('build-copy'))
      const copy = this.copies[i - 1]
      copy.position
        .set(...cell)
        .scaleInPlace(VoxelSize)
        .addInPlace(this.origin)
      copy.isPickable = false
      copy.isVisible = true
    }
    for (let i = this.cells.length - 1; i < this.copies.length; i++) this.copies[i].isVisible = false
    if (count !== this.cells.length) {
      const matched = aligned && this.cells.length === this.snap + 1
      this.feedback(matched ? 'build.select' : 'build.extend')
      this.hint = this.cells.length + (matched ? ' blocks - same height' : ' blocks')
    }
    return t
  }

  tick(paused = false) {
    this.mop?.broadcast()
    if (paused && this.tray.painting) {
      this.armed = false
      this.sticker?.setEnabled(false)
      this.mop?.stop()
      this.mop?.hide()
      return ''
    }
    if (this.pending.length && this.surface !== this.parcel.voxelMesh) this.clearCells()
    this.right.getWorldPointerRayToRef(this.ray)
    this.ray.length = 20
    const { direction, origin } = this.ray
    const menu = this.tray.mesh.isEnabled()
    this.beam.isVisible = menu || !this.tray.painting
    if (!this.beam.isVisible) {
      const roller = this.tray.tab === 'roller'
      this.ray.length = 0.85
      if (this.jumping) return ''
      if (this.saving) return 'saving tag...'
      this.sticker ??= wristSticker(this.left, 'tag-run')
      if (!this.sticker.isEnabled()) this.sticker.setEnabled(true)
      this.mop ??= new XRMop(this.parcel, this.right)
      const hit = this.surfaceHit()
      this.mop.tick(hit.pickedMesh === this.parcel.glassMesh ? null : hit, this.ray, roller)
      return this.hint
    }
    const distance = menu ? this.tray.aim(this.ray) : this.drawing ? this.stretch() : this.aim()
    this.beam.scaling.z = distance
    this.beam.position
      .copyFrom(direction)
      .scaleInPlace(distance * 0.5)
      .addInPlace(origin)
    this.beam.setDirection(direction)
    return menu ? '' : this.hint
  }

  trigger(pressed: boolean) {
    if (this.saving) return
    if (!this.tray.mesh.isEnabled() && this.tray.painting) return
    if (pressed) {
      this.tick()
      if (this.tray.mesh.isEnabled()) {
        if (this.tray.save) {
          if (this.mop?.marked) void this.saveTag(this.mop)
          return
        }
        if (this.tray.choose()) {
          this.feedback('build.select')
          if (this.tray.active && this.tray.painting) return this.menu(false)
          this.material()
        }
      } else if (this.tray.tab !== 'blocks') {
        if (this.target && !this.art) this.art = new XRArt(this.parcel, this.target)
        if (!this.art) return
        this.art.grab(this.ray, this.beam.scaling.z)
        this.tick()
        this.feedback('build.select')
      } else if (this.valid) {
        const d = this.ray.direction
        this.plane = Math.abs(d.x) > Math.abs(d.z) ? 'x' : 'z'
        this.axis = null
        this.steps = 0
        const last = this.history[this.history.length - 1]
        this.snap = last && 'cells' in last && last.cells.length > 1 ? last.cells[last.cells.length - 1][1] - this.start[1] : 0
        this.cells = [[...this.start]]
        this.drawing = true
        this.feedback('build.extend')
      }
      return
    }
    if (this.art?.held) return void this.place(this.art)
    if (!this.drawing) return
    const cells = this.cells
    this.cancel()
    if (!this.writable() || !cells.every((cell) => this.empty(...cell))) return
    const block = this.tray.block
    this.parcel.set(cells, block)
    this.showCells(cells)
    this.remember({ cells, block })
  }

  private async saveTag(mop: XRMop) {
    const parcel = this.parcel
    const status = (text: string) => {
      if (this.mop !== mop) return
      this.hint = this.tray.tag = text
      if (this.tray.mesh.isEnabled()) this.tray.draw()
    }
    if (!this.writable()) return status('cannot edit this parcel')
    if (!window.user?.wallet) return status('sign in at voxels.com/pair')
    if (!parcel.budget.hasBudgetFor('image')) return status('image limit reached')
    this.saving = true
    status('saving tag...')
    try {
      const { canvas, pose } = mop.image()
      const [x, y, z, yaw, w, h] = pose
      parcel.syncWorldBounds()
      const center = new BABYLON.Vector3(x, y, z).addInPlace(parcel.transform.position)
      const half = new BABYLON.Vector3((Math.cos(yaw) * w) / 2, h / 2, (-Math.sin(yaw) * w) / 2)
      if (!parcel.featureBounds.intersectsPoint(center.add(half)) || !parcel.featureBounds.intersectsPoint(center.subtract(half))) return status('outside parcel bounds')
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob || this.mop !== mop || !this.writable()) return status('save failed - retry')
      const file = new File([blob], `tag-${canvas.width}x${canvas.height}.png`, { type: 'image/png' })
      const result = await uploadMedia(file, 'parcel-content', true)
      if (!result.success || this.mop !== mop || !this.writable()) return status('save failed - retry')
      const feature = await parcel.createFeature({
        type: 'image',
        url: result.location,
        position: [x, y, z],
        rotation: [0, yaw, 0],
        scale: [w, h, 0],
        transparent: true,
        stretch: true,
        blendMode: 'Combine',
        wrapMode: 'Clamp',
      })
      if (feature.disposed || this.mop !== mop || !this.writable()) {
        if (!feature.disposed) parcel.destroyFeature(feature)
        return status('save failed - retry')
      }
      feature.sendToServer()
      this.remember({ feature, saved: JSON.stringify(feature.description) })
      mop.clear()
      status('tag saved')
    } catch {
      status('save failed - retry')
    } finally {
      this.saving = false
    }
  }

  private remember(edit: Stroke | ArtEdit) {
    this.history.push(edit)
    if (this.history.length > 32) this.history.shift()
    this.feedback('build.place')
  }

  private async place(art: XRArt) {
    this.saving = true
    try {
      const edit = await art.place(() => this.art === art && !!this.writable())
      if (art !== this.art) return
      this.cancel()
      if (edit === null) return
      if (!edit) this.hint = 'art not placed'
      else {
        this.remember(edit)
        this.hint = 'placed - X to undo'
      }
    } catch {
      this.cancel()
      this.hint = 'could not place art'
    } finally {
      this.saving = false
    }
  }

  grip() {
    if (this.tray.tab !== 'blocks') return
    if (this.drawing) return this.cancel()
    if (this.tray.mesh.isEnabled() || !this.sample || !(this.sample % 32)) return
    this.tray.block = this.sample
    this.material()
    this.hint = 'block copied'
    this.feedback('build.select')
  }

  writable() {
    const p = this.parcel
    return p.canEdit && p.field && p.voxelMesh && (p.localOnly || typeof p.id !== 'number' || p.grid.isOpen)
  }

  tracked(manager: BABYLON.WebXRSessionManager) {
    try {
      return manager.session.visibilityState === 'visible' && !!manager.currentFrame?.getPose(this.right.inputSource.targetRaySpace, manager.referenceSpace)
    } catch {
      return false
    }
  }

  undo() {
    if (this.saving || this.jumping) return
    if (this.tray.painting) {
      this.mop?.clear()
      this.tray.tag = this.hint = ''
      if (this.tray.mesh.isEnabled()) this.tray.draw()
      return
    }
    if (this.drawing || this.art) return this.cancel()
    if (!this.writable()) return
    const stroke = this.history.pop()
    if (!stroke) return
    if ('feature' in stroke) {
      const { feature, before, saved } = stroke
      if (feature.disposed || JSON.stringify(feature.description) !== saved) return
      if (before) feature.set(before)
      else feature.delete()
    } else {
      this.clearCells(stroke.cells.length)
      const cells = stroke.cells.filter((cell) => this.parcel.field!.get(...cell) === stroke.block)
      if (!cells.length) return
      this.parcel.set(cells, 0)
    }
    this.feedback('build.select')
    this.hint = 'undone'
  }

  dispose() {
    this.cancel()
    this.sticker?.dispose(false, true)
    this.mop?.dispose()
    this.mop = undefined
    this.clearCells()
    this.tray.dispose()
    this.beam.dispose(false, true)
    this.ghost.material?.dispose()
    this.ghost.dispose()
    window.ui?.scheduleCompile()
  }
}
