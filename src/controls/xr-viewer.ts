// Only the viewing copy moves. Its depth stays fixed so the controls remain in front.
export default class XRViewer {
  private plane: BABYLON.Mesh
  private anchor: BABYLON.Matrix
  private inverse: BABYLON.Matrix
  private width: number
  private height: number
  private size = BABYLON.Vector3.One()
  private left = BABYLON.Vector3.Zero()
  private right = BABYLON.Vector3.Zero()
  private start = BABYLON.Vector3.Zero()
  private offset = BABYLON.Vector3.Zero()
  private span = 0
  private zoom = 1
  private hands = 0
  private borrowed = false

  constructor(
    private panel: BABYLON.Mesh,
    camera: BABYLON.WebXRCamera,
  ) {
    this.anchor = panel.computeWorldMatrix(true).clone()
    this.inverse = BABYLON.Matrix.Invert(this.anchor)
    const projection = (camera.rigCameras[0] || camera).getProjectionMatrix().m
    this.width = Math.min(2.4, 3 / Math.abs(projection[0]))
    this.height = Math.min(1.7, 3 / Math.abs(projection[5]) - 0.36)
    this.plane = BABYLON.MeshBuilder.CreatePlane('xr-artwork', { size: 1 }, panel.getScene())
    this.plane.rotationQuaternion = panel.rotationQuaternion!.clone()
    this.plane.renderingGroupId = panel.renderingGroupId
    this.plane.isPickable = this.plane.isVisible = false
  }

  get ready() {
    return !!this.plane.material
  }

  load(image: HTMLImageElement | BABYLON.BaseTexture) {
    const scene = this.plane.getScene()
    const mat = new BABYLON.StandardMaterial('xr-artwork', scene)
    mat.disableLighting = true
    let size: { width: number; height: number }
    if (image instanceof BABYLON.BaseTexture) {
      this.borrowed = true
      mat.emissiveTexture = image
      size = image.getSize()
    } else {
      // WebGPU needs Babylon's ImageBitmap loader. An HTMLImageElement buffer uploads no pixels.
      mat.emissiveTexture = new BABYLON.Texture(image.src, scene, scene.getEngine().isWebGPU ? undefined : { buffer: image, deleteBuffer: true })
      size = { width: image.naturalWidth, height: image.naturalHeight }
    }
    this.plane.material = mat
    const width = size.width || 1
    const height = size.height || 1
    const scale = Math.min(this.width / width, this.height / height)
    this.size.set(width * scale, height * scale, 1)
    this.reset()
  }

  show(open: boolean) {
    this.hands = 0
    this.plane.isVisible = open && !!this.plane.material
    BABYLON.Vector3.TransformCoordinatesFromFloatsToRef(0, open ? -this.height / 2 - 0.03 : 0, 0, this.anchor, this.panel.position)
  }

  reset() {
    this.hands = 0
    this.plane.scaling.copyFrom(this.size)
    BABYLON.Vector3.TransformCoordinatesFromFloatsToRef(0, 0.15, 0.02, this.anchor, this.plane.position)
  }

  get held() {
    return !!this.hands
  }

  tick(input: BABYLON.WebXRInputSource[], manager: BABYLON.WebXRSessionManager) {
    let hands = 0
    if (this.plane.isVisible && manager.session.visibilityState === 'visible') {
      for (const source of input) {
        if (!source.motionController?.getComponentOfType('squeeze')?.pressed) continue
        try {
          if (!manager.currentFrame?.getPose(source.inputSource.targetRaySpace, manager.referenceSpace)) continue
        } catch {
          continue
        }
        const left = source.inputSource.handedness === 'left'
        BABYLON.Vector3.TransformCoordinatesToRef((source.grip || source.pointer).absolutePosition, this.inverse, left ? this.left : this.right)
        hands |= left ? 1 : 2
      }
    }
    if (!hands) {
      this.hands = 0
      return
    }
    const point = hands === 1 ? this.left : this.right
    const span = hands === 3 ? Math.max(0.08, BABYLON.Vector3.Distance(this.left, this.right)) : 0
    if (hands === 3) BABYLON.Vector3.CenterToRef(this.left, this.right, point)
    // Re-grab at the current pose whenever a hand joins or leaves.
    if (this.hands !== hands) {
      this.hands = hands
      this.span = span
      this.zoom = this.plane.scaling.x / this.size.x
      this.start.copyFrom(point)
      BABYLON.Vector3.TransformCoordinatesToRef(this.plane.position, this.inverse, this.offset)
    }
    const zoom = this.span ? Math.max(0.5, Math.min(5, (this.zoom * span) / this.span)) : this.zoom
    const ratio = zoom / this.zoom
    const scale = this.plane.scaling.set(this.size.x * zoom, this.size.y * zoom, 1)
    const x = point.x - this.start.x + this.offset.x * ratio
    const y = point.y - this.start.y + (this.offset.y - 0.15) * ratio
    BABYLON.Vector3.TransformCoordinatesFromFloatsToRef(BABYLON.Scalar.Clamp(x, -scale.x / 2, scale.x / 2), 0.15 + BABYLON.Scalar.Clamp(y, -scale.y / 2, scale.y / 2), 0.02, this.anchor, this.plane.position)
  }

  dispose() {
    // A fallback texture belongs to the parcel, even after this viewer closes.
    this.plane.material?.dispose(false, !this.borrowed)
    this.plane.dispose()
  }
}
