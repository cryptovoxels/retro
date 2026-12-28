import { defaultColors } from '../../common/content/blocks'
import { imageUrlViaProxy } from '../utils/helpers'

const [white, grey, black, , , mint] = defaultColors

export type XRCard = {
  title: string
  subtitle?: string
  text?: string
  image?: string
  action?: { label: string; run: () => void }
}

// Long URLs and token IDs need hard breaks too. Keep every character legible.
function wrap(text: string, width: number) {
  const lines = []
  for (let line of text.split('\n')) {
    while (line.length > width) {
      const end = line.lastIndexOf(' ', width)
      const at = end > width / 2 ? end : width
      lines.push(line.slice(0, at))
      line = line.slice(at).trimStart()
    }
    lines.push(line)
  }
  return lines
}

export default class XRPanel {
  private mesh: BABYLON.Mesh
  private marker: BABYLON.Mesh
  private texture: BABYLON.DynamicTexture
  private ray = new BABYLON.Ray(BABYLON.Vector3.Zero(), BABYLON.Vector3.Forward())
  private image = new Image()
  private status = 'Loading artwork...'
  private hover = -1
  private page = 0
  private lines: string[]
  private pages: number
  private count: number

  constructor(
    camera: BABYLON.WebXRCamera,
    readonly card: XRCard,
    private close: () => void,
  ) {
    const scene = camera.getScene()
    this.texture = new BABYLON.DynamicTexture('xr-panel', { width: 1280, height: 800 }, scene, false)
    const mat = new BABYLON.StandardMaterial('xr-panel', scene)
    mat.emissiveTexture = this.texture
    mat.disableLighting = true
    this.mesh = BABYLON.MeshBuilder.CreatePlane('xr-panel', { width: 1.5, height: 0.9375 }, scene)
    this.mesh.material = mat
    this.mesh.renderingGroupId = 3
    this.mesh.position.copyFrom(camera.getFrontPosition(1.6))
    this.mesh.rotationQuaternion = camera.rotationQuaternion.clone()
    this.mesh.computeWorldMatrix(true)
    this.lines = wrap(card.text || '', card.image ? 26 : 54)
    this.pages = Math.ceil(this.lines.length / 9)
    this.count = 1 + Number(this.pages > 1) + Number(!!card.action)
    // Move a small underline on hover instead of uploading the 4 MB artwork canvas.
    const ink = new BABYLON.StandardMaterial('xr-hover', scene)
    ink.disableLighting = true
    ink.emissiveColor = BABYLON.Color3.FromHexString(mint)
    this.marker = BABYLON.MeshBuilder.CreatePlane('xr-hover', { width: 1.5 / this.count - 0.04, height: 0.014 }, scene)
    this.marker.material = ink
    this.marker.parent = this.mesh
    this.marker.position.set(0, -0.422, -0.002)
    this.marker.renderingGroupId = this.mesh.renderingGroupId
    this.marker.isPickable = this.marker.isVisible = false
    if (card.image) {
      const url = card.image
      const remote = /^https?:\/\//i.test(url) && !url.startsWith(location.origin + '/')
      const preview = imageUrlViaProxy(url, 768, 768)
      this.image.crossOrigin = 'anonymous'
      this.image.decoding = 'async'
      this.image.onload = async () => {
        try {
          await this.image.decode()
        } catch {}
        if (!this.mesh.isDisposed()) this.draw()
      }
      this.image.onerror = () => {
        this.image.onerror = () => {
          this.status = 'Artwork unavailable'
          this.draw()
        }
        this.image.src = remote ? url : preview
      }
      this.image.src = remote ? preview : url
    }
    this.draw()
  }

  distant(camera: BABYLON.WebXRCamera) {
    return BABYLON.Vector3.DistanceSquared(this.mesh.position, camera.position) > 9
  }

  aim(controller: BABYLON.WebXRInputSource) {
    controller.getWorldPointerRayToRef(this.ray)
    const uv = this.ray.intersectsMesh(this.mesh).getTextureCoordinates()
    const i = uv && uv.y >= 0.04 && uv.y <= 0.2 ? Math.min(this.count - 1, Math.floor(uv.x * this.count)) : -1
    if (i === this.hover) return
    this.hover = i
    this.marker.isVisible = i >= 0
    this.marker.position.x = ((i + 0.5) / this.count - 0.5) * 1.5
  }

  choose() {
    if (this.hover < 0) return
    if (this.hover === 1 && this.pages > 1) return this.next()
    this.close()
    if (this.hover) this.card.action?.run()
  }

  next() {
    if (this.pages < 2) return
    this.page = (this.page + 1) % this.pages
    this.draw()
  }

  private draw() {
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    const { title, subtitle, image, action } = this.card
    const x = image ? 656 : 48
    const width = 1232 - x
    ctx.fillStyle = black
    ctx.fillRect(0, 0, 1280, 800)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = white
    if (image) {
      const { naturalWidth: w, naturalHeight: h } = this.image
      if (w && h) {
        const scale = 576 / Math.max(w, h)
        ctx.drawImage(this.image, 320 - (w * scale) / 2, 320 - (h * scale) / 2, w * scale, h * scale)
      } else {
        ctx.font = '36px monospace'
        ctx.fillText(this.status, 80, 320)
      }
    }
    ctx.font = 'bold 50px monospace'
    ctx.fillText(title, x, 72, width)
    ctx.fillStyle = mint
    ctx.font = 'bold 36px monospace'
    ctx.fillText(subtitle || '', x, 140, width)
    ctx.fillStyle = white
    ctx.font = '36px monospace'
    this.lines.slice(this.page * 9, this.page * 9 + 9).forEach((line, i) => ctx.fillText(line, x, 212 + i * 48, width))
    const labels = ['X  close']
    if (this.pages > 1) labels.push('Y  next ' + (this.page + 1) + '/' + this.pages)
    if (action) labels.push(action.label)
    ctx.textAlign = 'center'
    ctx.font = 'bold 42px monospace'
    const w = 1280 / this.count
    labels.forEach((label, i) => {
      ctx.fillStyle = grey
      ctx.fillRect(i * w + 16, 640, w - 32, 128)
      ctx.fillStyle = black
      ctx.fillRect(i * w + 20, 644, w - 40, 120)
      ctx.fillStyle = white
      ctx.fillText(label, (i + 0.5) * w, 704, w - 64)
    })
    this.texture.update()
  }

  dispose() {
    this.image.onload = this.image.onerror = null
    this.mesh.dispose(false, true)
  }
}
