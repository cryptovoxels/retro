import type Controls from './controls'
import Stick from './utils/stick'
import { collectMetadata, playShutter, WompSize } from '../ui/take-womp'
import type { PendingWomp } from '../store'
import { CAMERA_HEIGHT, fetchFromMPServer } from '../../common/helpers/utils'
import { runGrid } from '../mono-pool'
import { wristSticker } from '../utils'

export default class WompStick extends Stick {
  pose = [0, 0, 0, 0, 0, 0]
  selfie = true
  length = 1.15
  extend = 0
  private camera: BABYLON.FreeCamera
  private flip = BABYLON.Quaternion.RotationYawPitchRoll(Math.PI, 0, 0)
  private preview: BABYLON.RenderTargetTexture
  private ray = new BABYLON.Ray(BABYLON.Vector3.Zero(), BABYLON.Vector3.Forward())
  private target = BABYLON.Vector3.Zero()
  private next = 0
  private due = 0
  private capturing = false
  private sticker?: BABYLON.Mesh
  private hopping = false
  private hint = ''
  private until = 0

  constructor(
    readonly hand: BABYLON.WebXRInputSource,
    private controls: Controls,
    private finish: (photo?: PendingWomp) => void,
  ) {
    const scene = hand.pointer.getScene()
    super(scene)
    this.camera = new BABYLON.FreeCamera('womp', BABYLON.Vector3.Zero(), scene)
    this.camera.rotationQuaternion = BABYLON.Quaternion.Identity()
    this.camera.minZ = 0.07
    this.camera.maxZ = 160
    this.camera.fov = 1.15
    this.preview = new BABYLON.RenderTargetTexture('womp', 320, scene, false, false)
    this.preview.activeCamera = this.camera
    this.preview.renderParticles = false
    // The headset's active list misses people and scenery behind the wearer.
    const visible: BABYLON.AbstractMesh[] = []
    const planes = BABYLON.Frustum.GetPlanes(BABYLON.Matrix.Identity())
    this.preview.getCustomRenderList = () => {
      BABYLON.Frustum.GetPlanesToRef(scene.getTransformMatrix(), planes)
      visible.length = 0
      for (const mesh of scene.meshes) {
        if (!mesh.isVisible || !mesh.isEnabled() || !mesh.visibility || mesh.name === 'xr-hint' || mesh === this.sticker) continue
        if (!mesh.isWorldMatrixFrozen) mesh.computeWorldMatrix()
        if (mesh.infiniteDistance || mesh.hasInstances || mesh.isInFrustum(planes)) visible.push(mesh)
      }
      return visible
    }
    const screen = BABYLON.MeshBuilder.CreatePlane('womp-preview', { size: 0.324 }, scene)
    screen.parent = this.head
    screen.position.z = -0.019
    screen.isPickable = false
    const mat = new BABYLON.StandardMaterial('womp-preview', scene)
    mat.emissiveTexture = this.preview
    mat.disableLighting = true
    screen.material = mat
  }

  shutter(delay = 0) {
    if (!this.capturing && !this.due) this.due = performance.now() + delay
  }

  async hop(visited: Set<number>) {
    const grid = this.controls.grid
    if (!this.sticker || this.hopping || this.due || this.capturing || !grid?.openWorldReady || grid.isolating || performance.now() < this.until) return
    const current = grid.currentParcel(true)?.id
    if (typeof current === 'string') return
    this.hopping = true
    this.hint = 'Womp Hop - looking for people...'
    try {
      const data = await fetchFromMPServer<{ activeParcels: Record<number, number> }>('/api/active-parcels.json', { signal: AbortSignal.timeout(5000) })
      if (!data?.activeParcels) {
        this.hint = 'Womp Hop unavailable - try again'
        return
      }
      const spot = await runGrid((w) => w.wompSpot(data.activeParcels, current, visited))
      if (this.root.isDisposed() || this.due || this.capturing || !grid.openWorldReady || grid.currentParcel(true)?.id !== current) return
      if (!spot) {
        this.hint = 'No other busy spots right now'
        return
      }
      if (spot.reset) visited.clear()
      if (current !== undefined) visited.add(current)
      this.hint = 'Womp Hop - joining the crowd'
      this.controls.persona.teleport({ position: new BABYLON.Vector3(spot.x, spot.y + CAMERA_HEIGHT, spot.z) })
    } catch {
      this.hint = 'Womp Hop unavailable - try again'
    } finally {
      this.hopping = false
      this.until = performance.now() + 2000
    }
  }

  tick(dt: number, left?: BABYLON.WebXRInputSource, canHop = true) {
    if (this.capturing) return 'Developing...'
    const now = performance.now()
    if (canHop && left && this.controls.grid?.openWorldReady && !this.controls.grid.isolating) this.sticker ??= wristSticker(left, 'womp-hop')
    this.length = BABYLON.Scalar.Clamp(this.length + this.extend * dt, 0.45, 2)
    this.hand.getWorldPointerRayToRef(this.ray)
    const { origin, direction } = this.ray
    if (this.hand.grip) origin.copyFrom(this.hand.grip.absolutePosition)
    const base = this.controls.persona.position
    origin.subtractToRef(base, this.target).toArray(this.pose)
    direction.scaleAndAddToRef(this.length, this.target).toArray(this.pose, 3)
    this.pose[6] = this.hand.pointer.absoluteRotationQuaternion.toEulerAnglesToRef(this.target).z
    if (left) (left.grip ?? left.pointer).absolutePosition.subtractToRef(base, this.target).toArray(this.pose, 7)
    else this.pose.length = 7
    this.place(this.pose, base)
    if (this.due && now >= this.due) {
      this.capturing = true
      void this.capture().then(this.finish, () => this.finish())
      return 'Developing...'
    }
    if (now >= this.next) {
      this.next = now + 1000 / 12
      this.render()
    }
    if (this.due) return String(Math.ceil((this.due - now) / 1000))
    if (this.hopping || now < this.until) return this.hint
    if (this.sticker) return 'L hop   R snap   A flip   B timer\nStick length   X put away'
    return 'Trigger snap   A flip   B 3s timer\nStick length   X put away'
  }

  private render() {
    this.head.computeWorldMatrix(true)
    this.camera.position.copyFrom(this.head.absolutePosition)
    const rotation = this.camera.rotationQuaternion!
    BABYLON.Quaternion.FromEulerVectorToRef(this.root.rotation, rotation)
    if (this.selfie) rotation.multiplyInPlace(this.flip)
    const avatar = this.controls.persona.avatar
    const yaw = avatar?.orientation.y
    const hidden = this.selfie ? this.head : this.root
    hidden.setEnabled(false)
    try {
      if (this.selfie && avatar) {
        this.camera.position.subtractToRef(avatar.position, this.target)
        avatar.orientation.y = Math.atan2(this.target.x, this.target.z)
      }
      avatar?.show()
      if (avatar?.skeleton) {
        this.poseArms(avatar, this.pose, this.controls.persona.position)
        avatar.skeleton.prepare(true)
      }
      this.preview.render()
    } finally {
      if (avatar && yaw !== undefined) avatar.orientation.y = yaw
      avatar?.hide()
      hidden.setEnabled(true)
    }
  }

  private async capture(): Promise<PendingWomp | undefined> {
    const coords = this.controls.getCoords()
    const parcel = this.controls.grid?.currentOrNearestParcel()
    if (!coords || !parcel) return
    this.preview.resize(WompSize)
    let metadata: PendingWomp['metadata'] = { avatars: [], art: [] }
    this.preview.onBeforeRenderObservable.addOnce(() => (metadata = collectMetadata(this.camera.getScene())))
    this.render()
    playShutter()
    void this.hand.motionController?.pulse(0.45, 60).catch(() => {})
    const pixels = await this.preview.readPixels()
    if (!pixels || this.root.isDisposed()) return
    const image = await BABYLON.Tools.DumpDataAsync(WompSize.width, WompSize.height, pixels, 'image/jpeg', undefined, true)
    if (typeof image === 'string') return { image, coords, parcel, metadata }
  }

  dispose() {
    this.sticker?.dispose(false, true)
    this.camera.dispose()
    this.root.dispose(false, true)
  }
}
