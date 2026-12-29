import type Controls from './controls'
import Stick from './utils/stick'
import { collectMetadata, playShutter, WompSize } from '../ui/take-womp'
import type { PendingWomp } from '../store'

export default class WompStick extends Stick {
  pose = [0, 0, 0, 0, 0, 0]
  selfie = true
  length = 1.15
  extend = 0
  private camera: BABYLON.FreeCamera
  private preview: BABYLON.RenderTargetTexture
  private ray = new BABYLON.Ray(BABYLON.Vector3.Zero(), BABYLON.Vector3.Forward())
  private target = BABYLON.Vector3.Zero()
  private next = 0
  private due = 0
  private capturing = false

  constructor(
    readonly hand: BABYLON.WebXRInputSource,
    private controls: Controls,
    private finish: (photo?: PendingWomp) => void,
  ) {
    const scene = hand.pointer.getScene()
    super(scene)
    this.camera = new BABYLON.FreeCamera('womp', BABYLON.Vector3.Zero(), scene)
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
        if (!mesh.isVisible || !mesh.isEnabled() || !mesh.visibility || mesh.name === 'xr-hint') continue
        if (!mesh.isWorldMatrixFrozen) mesh.computeWorldMatrix()
        if (mesh.infiniteDistance || mesh.hasInstances || mesh.isInFrustum(planes)) visible.push(mesh)
      }
      return visible
    }
    const screen = BABYLON.MeshBuilder.CreatePlane('womp-preview', { size: 0.365 }, scene)
    screen.parent = this.head
    screen.position.z = -0.036
    screen.isPickable = false
    const mat = new BABYLON.StandardMaterial('womp-preview', scene)
    mat.emissiveTexture = this.preview
    mat.disableLighting = true
    screen.material = mat
  }

  shutter(delay = 0) {
    if (!this.capturing && !this.due) this.due = performance.now() + delay
  }

  tick(head: BABYLON.WebXRCamera, dt: number) {
    if (this.capturing) return 'Developing...'
    const now = performance.now()
    this.length = BABYLON.Scalar.Clamp(this.length + this.extend * dt, 0.45, 2)
    this.hand.getWorldPointerRayToRef(this.ray)
    const { origin, direction } = this.ray
    const base = this.controls.persona.position
    origin.subtractToRef(base, this.target).toArray(this.pose)
    direction.scaleAndAddToRef(this.length, this.target).toArray(this.pose, 3)
    this.place(this.pose, base)
    if (this.due && now >= this.due) {
      this.capturing = true
      void this.capture(head).then(this.finish, () => this.finish())
      return 'Developing...'
    }
    if (now >= this.next) {
      this.next = now + 1000 / 12
      this.render(head)
    }
    if (this.due) return String(Math.ceil((this.due - now) / 1000))
    return 'Trigger snap   A flip   B 3s timer\nStick length   X put away'
  }

  private render(head: BABYLON.WebXRCamera) {
    this.head.computeWorldMatrix(true)
    const eye = this.camera.position.copyFrom(this.head.absolutePosition)
    if (this.selfie) {
      this.target.copyFrom(head.position)
      this.target.y -= 0.35
    } else eye.addToRef(this.ray.direction, this.target)
    this.camera.setTarget(this.target)
    const avatar = this.controls.persona.avatar
    this.root.setEnabled(false)
    try {
      avatar?.show()
      this.preview.render()
    } finally {
      avatar?.hide()
      this.root.setEnabled(true)
    }
  }

  private async capture(head: BABYLON.WebXRCamera): Promise<PendingWomp | undefined> {
    const coords = this.controls.getCoords()
    const parcel = this.controls.grid?.currentOrNearestParcel()
    if (!coords || !parcel) return
    this.preview.resize(WompSize)
    let metadata: PendingWomp['metadata'] = { avatars: [], art: [] }
    this.preview.onBeforeRenderObservable.addOnce(() => (metadata = collectMetadata(this.camera.getScene())))
    this.render(head)
    playShutter()
    void this.hand.motionController?.pulse(0.45, 60).catch(() => {})
    const pixels = await this.preview.readPixels()
    if (!pixels || this.root.isDisposed()) return
    const image = await BABYLON.Tools.DumpDataAsync(WompSize.width, WompSize.height, pixels, 'image/jpeg', undefined, true)
    if (typeof image === 'string') return { image, coords, parcel, metadata }
  }

  dispose() {
    this.camera.dispose()
    this.root.dispose(false, true)
  }
}
