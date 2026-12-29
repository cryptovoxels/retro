import { defaultColors } from '../../common/content/blocks'
import { imageUrlViaProxy } from '../utils/helpers'
import XRViewer from './xr-viewer'

const [white, grey, black, , , mint] = defaultColors

export type XRCard = {
  title: string
  subtitle?: string
  text?: string
  image?: string
  nft?: boolean
  fallback?: BABYLON.BaseTexture | null
  alternate?: { label: string; run: () => void }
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
  readonly viewer?: XRViewer

  private get focus() {
    return !!this.viewer && !this.page
  }

  private get count() {
    return this.focus ? 3 : 1 + Number(this.pages > 1) + Number(!!this.card.alternate) + Number(!!this.card.action)
  }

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
    if (card.nft && (card.image || card.fallback?.isReady())) this.viewer = new XRViewer(this.mesh, camera)
    this.lines = wrap(card.text || '', card.image && !this.viewer ? 26 : 54)
    this.pages = Math.ceil(this.lines.length / 9) + Number(!!this.viewer)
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
      const size = this.viewer ? 1536 : 768
      const preview = url.startsWith('data:') ? url : imageUrlViaProxy(url, size, size)
      this.image.crossOrigin = 'anonymous'
      this.image.decoding = 'async'
      this.image.onload = async () => {
        try {
          await this.image.decode()
        } catch {}
        if (this.mesh.isDisposed()) return
        this.viewer?.load(this.image)
        this.draw()
      }
      this.image.onerror = () => {
        this.image.onerror = () => {
          this.status = 'Artwork unavailable'
          if (card.fallback?.isReady()) this.viewer?.load(card.fallback)
          this.draw()
        }
        this.image.src = remote ? url : preview
      }
      this.image.src = remote ? preview : url
    } else if (card.fallback?.isReady()) this.viewer?.load(card.fallback)
    this.draw()
  }

  distant(camera: BABYLON.WebXRCamera) {
    return BABYLON.Vector3.DistanceSquared(this.mesh.position, camera.position) > 9
  }

  aim(controller: BABYLON.WebXRInputSource) {
    controller.getWorldPointerRayToRef(this.ray)
    const uv = this.ray.intersectsMesh(this.mesh).getTextureCoordinates()
    const v = uv && uv.y * this.mesh.scaling.y
    const i = uv && v && v >= 0.04 && v <= 0.2 && !this.viewer?.held ? Math.min(this.count - 1, Math.floor(uv.x * this.count)) : -1
    if (i === this.hover) return
    this.hover = i
    this.marker.isVisible = i >= 0
    this.marker.position.x = ((i + 0.5) / this.count - 0.5) * 1.5
  }

  choose() {
    if (this.hover < 0) return
    if (this.hover === 1 && this.pages > 1) return this.next()
    if (this.focus && this.hover === 2) return this.viewer!.reset()
    this.close()
    if (this.hover === 1 + Number(this.pages > 1) && this.card.alternate) return this.card.alternate.run()
    if (this.hover) this.card.action?.run()
  }

  next() {
    if (this.pages < 2) return
    this.page = (this.page + 1) % this.pages
    this.draw()
  }

  private draw() {
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    const { title, subtitle, action } = this.card
    const image = !this.viewer && this.card.image
    if (this.viewer) {
      this.viewer.show(this.focus)
      // Keep just the control strip below the artwork. UV picking uses the same crop.
      const crop = this.focus ? 0.275 : 1
      this.texture.vScale = this.mesh.scaling.y = crop
      this.marker.scaling.y = 1 / crop
      this.marker.position.y = -0.46875 + 0.047 / crop
      this.marker.isVisible = false
      this.hover = -1
      this.mesh.computeWorldMatrix(true)
    }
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
    const start = (this.page - Number(!!this.viewer)) * 9
    if (this.focus) {
      ctx.textAlign = 'center'
      ctx.fillStyle = mint
      ctx.fillText(this.viewer?.ready ? 'Grip to move   /   Hold both grips + spread to zoom' : this.status, 640, 611, 1200)
    } else this.lines.slice(start, start + 9).forEach((line, i) => ctx.fillText(line, x, 212 + i * 48, width))
    const labels = [this.card.alternate && image ? 'X  discard' : 'X  close']
    if (this.focus) labels.push('Y  details', 'Reset')
    else {
      if (this.viewer) labels.push(this.page === this.pages - 1 ? 'Y  art' : 'Y  next ' + this.page + '/' + (this.pages - 1))
      else if (this.pages > 1) labels.push('Y  next ' + (this.page + 1) + '/' + this.pages)
      if (this.card.alternate) labels.push(this.card.alternate.label)
      if (action) labels.push(action.label)
    }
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
    this.viewer?.dispose()
    this.mesh.dispose(false, true)
  }
}
