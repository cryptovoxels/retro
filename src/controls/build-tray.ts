import { defaultColors, getBlockId } from '../../common/content/blocks'
import { tilesetRuntimeUrl } from '../../common/helpers/parcel-compile'
import type Parcel from '../parcel'

const [white, grey, black, , , mint] = defaultColors

export default class BuildTray {
  mesh: BABYLON.Mesh
  private texture: BABYLON.DynamicTexture
  private atlas = new Image()
  private hover = -1
  private colors: string[]
  block = getBlockId(4, 0)
  active = false

  constructor(scene: BABYLON.Scene, parcel: Parcel) {
    this.colors = defaultColors.map((color, i) => parcel.palette?.[i] || color)
    this.texture = new BABYLON.DynamicTexture('build-tray', { width: 1024, height: 640 }, scene, false)
    const mat = new BABYLON.StandardMaterial('build-tray', scene)
    mat.emissiveTexture = this.texture
    mat.disableLighting = true
    this.mesh = BABYLON.MeshBuilder.CreatePlane('build-tray', { width: 0.52, height: 0.325 }, scene)
    this.mesh.billboardMode = BABYLON.AbstractMesh.BILLBOARDMODE_ALL
    this.mesh.material = mat
    this.mesh.isPickable = false
    this.atlas.crossOrigin = 'anonymous'
    this.atlas.onload = () => this.draw()
    this.atlas.src = parcel.tileset ? tilesetRuntimeUrl(parcel.tileset) : '/textures/atlas-ao.png'
    this.draw()
  }

  aim(ray: BABYLON.Ray) {
    const hit = ray.intersectsMesh(this.mesh)
    const uv = hit.getTextureCoordinates()
    const row = uv ? Math.floor((1 - uv.y) * 5) : 0
    const col = uv ? Math.min(7, Math.floor(uv.x * 8)) : 0
    const index = row === 4 ? (col < 4 ? 24 : 25) : (row - 1) * 8 + col
    if (this.hover !== index) {
      this.hover = index
      this.draw()
    }
    return hit.hit ? hit.distance : 1
  }

  choose() {
    const i = this.hover
    if (i < 0) return false
    if (i < 16) this.block = getBlockId(i, this.tint)
    else if (i < 24) this.block = getBlockId(this.tile, i - 16)
    this.active = i !== 25
    this.draw()
    return true
  }

  get tile() {
    return (this.block % 32) - 1
  }

  get tint() {
    return (this.block >> 5) & 7
  }

  get color() {
    return this.colors[this.tint]
  }

  draw() {
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    ctx.fillStyle = black
    ctx.fillRect(0, 0, 1024, 640)
    ctx.textAlign = 'center'
    ctx.font = 'bold 48px monospace'
    ctx.fillStyle = white
    ctx.fillText('blocks', 112, 77)
    ctx.fillStyle = mint
    ctx.font = 'bold 34px monospace'
    ctx.fillText(this.active ? 'release grip to build' : 'point + trigger to choose', 662, 74)
    const size = this.atlas.naturalWidth / 4
    for (let i = 0; i < 26; i++) {
      const x = i < 24 ? (i % 8) * 128 : (i - 24) * 512
      const y = 128 + Math.floor(i / 8) * 128
      const w = i < 24 ? 128 : 512
      const selected = i === this.tile || i === 16 + this.tint
      ctx.fillStyle = i === this.hover ? white : selected ? mint : grey
      ctx.fillRect(x + 8, y + 8, w - 16, 112)
      const inset = selected || i === this.hover ? 20 : 11
      ctx.fillStyle = i >= 16 && i < 24 ? this.colors[i - 16] : black
      ctx.fillRect(x + inset, y + inset, w - inset * 2, 128 - inset * 2)
      if (i >= 24 || i === 1 || (i < 16 && !size)) {
        ctx.fillStyle = white
        ctx.font = 'bold 40px monospace'
        ctx.fillText(i === 24 ? 'build' : i === 25 ? 'exit build' : i === 1 ? 'glass' : String(i + 1), x + w / 2, y + 78, w - 48)
      } else if (i < 16) {
        const tile = (i + 1) % 16
        ctx.drawImage(this.atlas, ((tile % 4) + 0.25) * size, (Math.floor(tile / 4) + 0.25) * size, size / 2, size / 2, x + inset, y + inset, 128 - inset * 2, 128 - inset * 2)
      }
      if (i === this.hover || selected) {
        ctx.strokeStyle = black
        ctx.lineWidth = 5
        ctx.strokeRect(x + inset, y + inset, w - inset * 2, 128 - inset * 2)
      }
    }
    this.texture.update()
  }

  dispose() {
    this.atlas.onload = null
    this.mesh.dispose(false, true)
  }
}
