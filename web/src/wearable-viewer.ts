import { createEngine } from '../../common/helpers/utils'
import { studioLight } from './helpers/scenes'
import voxImport from '../../common/vox-import/sync-vox-import'

export class WearableViewer {
  private readonly canvas: HTMLCanvasElement
  private engine?: BABYLON.Engine
  private scene?: BABYLON.Scene

  private camera?: BABYLON.ArcRotateCamera
  private ready?: Promise<void>
  private request = 0
  private mesh?: BABYLON.Mesh

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
  }

  private resize = new ResizeObserver(() => {
    this.engine?.resize()
    this.frame()
  })

  private frame() {
    if (!this.camera || !this.mesh || !this.canvas.clientWidth) return
    const camera = this.camera
    const half = this.mesh.getBoundingInfo().boundingBox.extendSizeWorld
    const aspect = this.canvas.clientHeight / this.canvas.clientWidth
    const radius = half.z + (1.2 * Math.max(half.y, half.x * aspect)) / Math.tan(camera.fov / 2)
    camera.lowerRadiusLimit = radius / 3
    camera.upperRadiusLimit = radius * 3
    camera.radius = radius
  }

  dispose() {
    this.request = -1
    this.resize.disconnect()
    this.scene?.dispose()
    this.engine?.dispose()
  }

  private async createScene() {
    this.engine = await createEngine(this.canvas, { audioEngine: true })
    if (this.request < 0) return this.engine.dispose()
    this.scene = new BABYLON.Scene(this.engine)
    this.scene.clearColor.set(0.6, 0.6, 0.6, 1)
    this.resize.observe(this.canvas)
    const camera = new BABYLON.ArcRotateCamera('wearable-camera', Math.PI / 2, Math.PI / 2, 3, BABYLON.Vector3.Zero(), this.scene)
    this.camera = camera
    camera.attachControl(this.canvas, true)
    camera.panningSensibility = 0
    camera.minZ = 0.01
    studioLight(this.scene)

    this.engine.runRenderLoop(() => this.scene?.render())
  }

  async loadURL(url: string) {
    if (this.request < 0) return
    const request = ++this.request
    await (this.ready ??= this.createScene())
    if (request !== this.request) return
    const mesh = await voxImport(url, this.scene!)
    if (request !== this.request) return mesh.dispose()
    this.mesh?.dispose(false, true)
    // Looking down -Z reverses the raw VOX X axis relative to the fitted avatar.
    mesh.scaling.x = -1
    mesh.computeWorldMatrix(true)
    const camera = this.camera!
    camera.setTarget(mesh.getBoundingInfo().boundingBox.centerWorld, false, true)
    camera.alpha = Math.PI / 2
    camera.beta = Math.PI / 2
    camera.inertialAlphaOffset = camera.inertialBetaOffset = camera.inertialRadiusOffset = 0

    const mat = new BABYLON.StandardMaterial('wearable', this.scene!)
    mat.specularColor.setAll(0)
    mesh.material = mat

    this.mesh = mesh
    this.frame()
  }
}
