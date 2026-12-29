import { defaultColors, getBlockId } from '../../common/content/blocks'
import { tilesetRuntimeUrl } from '../../common/helpers/parcel-compile'
import type Parcel from '../parcel'
import type { OpenSeaNFTV2Extended } from '../../common/messages/api-opensea'
import { imageUrlViaProxy } from '../utils/helpers'
import { walletNfts } from '../utils/wallet-nfts'

const [white, grey, black, , , mint] = defaultColors
const tabs = ['blocks', 'move art', 'my NFTs', 'mop', 'roller'] as const
const prev = 26 + tabs.length
const pageSize = 8

export default class BuildTray {
  mesh: BABYLON.Mesh
  private texture: BABYLON.DynamicTexture
  private atlas = new Image()
  private hover = -1
  private colors: string[]
  private nfts: OpenSeaNFTV2Extended[] = []
  private images: HTMLImageElement[] = []
  private page = 0
  private status = ''
  private dirty = false
  tab: (typeof tabs)[number] = 'blocks'
  selected?: { nft: OpenSeaNFTV2Extended; image: HTMLImageElement }
  block = getBlockId(4, 0)
  active = false
  tag = ''

  get painting() {
    return this.tab === 'mop' || this.tab === 'roller'
  }

  get save() {
    return this.painting && this.hover === prev + 2
  }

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
    let index = -1
    if (uv) {
      if (row === 0) index = 26 + Math.min(tabs.length - 1, Math.floor(uv.x * tabs.length))
      else if (row >= 4) {
        if (this.tab === 'my NFTs') index = col < 2 ? prev : col < 4 ? prev + 1 : col < 6 ? 24 : 25
        else index = col < 4 ? 24 : 25
      } else if (this.tab === 'blocks') index = (row - 1) * 8 + col
      else if (this.tab === 'my NFTs') index = this.status ? -1 : (uv.y > 0.5 ? 0 : 4) + (col >> 1)
      else if (this.painting && row === 3) index = this.tag ? prev + 2 : -1
      else index = 24
    }
    if (this.hover !== index || this.dirty) {
      this.hover = index
      this.draw()
    }
    return hit.hit ? hit.distance : 1
  }

  choose() {
    const i = this.hover
    if (i < 0) return false
    if (i >= 26) {
      if (i < prev) {
        const refresh = this.tab === 'my NFTs'
        this.tab = tabs[i - 26]
        this.selected = undefined
        this.active = true
        if (this.tab === 'my NFTs') void this.load(refresh)
      } else {
        const page = this.page + (i === prev ? -1 : 1)
        if (this.status || page < 0 || page * pageSize >= this.nfts.length) return false
        this.page = page
        this.selected = undefined
        this.active = true
        this.thumbnails()
      }
      this.draw()
      return true
    }
    if (this.tab === 'my NFTs' && i !== 25) {
      if (i === 24) return !!this.selected
      const nft = this.nfts[this.page * pageSize + i]
      const image = this.images[i]
      if (!nft || !image?.naturalWidth) return false
      this.selected = { nft, image }
    } else if (i < 16) this.block = getBlockId(i, this.tint)
    else if (i < 24) this.block = getBlockId(this.tile, i - 16)
    this.active = i !== 25
    this.draw()
    return true
  }

  private async load(refresh: boolean) {
    if (this.status === 'loading...') return
    this.status = 'loading...'
    const nfts = await walletNfts(refresh)
    if (this.mesh.isDisposed()) return
    this.nfts = nfts || []
    this.status = !window.user?.wallet ? 'sign in at voxels.com/pair' : !nfts ? 'tap my NFTs to retry' : !nfts.length ? 'no images on Ethereum or Base' : ''
    if (this.page * pageSize >= this.nfts.length) this.page = 0
    this.thumbnails()
    this.draw()
  }

  private thumbnails() {
    for (const image of this.images) image.onload = image.onerror = null
    this.images = this.nfts.slice(this.page * pageSize, (this.page + 1) * pageSize).map((nft) => {
      const image = new Image()
      image.crossOrigin = 'anonymous'
      image.decoding = 'async'
      const redraw = () => {
        this.dirty = true
      }
      image.onload = redraw
      image.onerror = () => {
        image.onerror = redraw
        if (nft.image_url?.startsWith('https://')) image.src = nft.image_url
        else redraw()
      }
      image.src = imageUrlViaProxy(nft.image_url!, 256, 256)
      return image
    })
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
    this.dirty = false
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    ctx.fillStyle = black
    ctx.fillRect(0, 0, 1024, 640)
    ctx.textAlign = 'center'
    const button = (text: string, i: number, x: number, y: number, w: number, selected = false) => {
      ctx.fillStyle = this.hover === i ? white : selected ? mint : grey
      ctx.fillRect(x + 8, y + 8, w - 16, 112)
      ctx.fillStyle = black
      ctx.font = 'bold 42px monospace'
      ctx.fillText(text, x + w / 2, y + 78, w - 44)
    }
    tabs.forEach((tab, i) => button(tab, 26 + i, (1024 * i) / tabs.length, 0, 1024 / tabs.length, this.tab === tab))
    const gallery = this.tab === 'my NFTs'
    if (gallery && !this.status) {
      const pages = Math.ceil(this.nfts.length / pageSize)
      if (this.page) button('< prev', prev, 0, 512, 256)
      if (this.page + 1 < pages) button('next >', prev + 1, 256, 512, 256)
      ctx.fillStyle = white
      if (pages === 1) ctx.fillText('Ethereum + Base', 256, 590, 480)
      else if (this.page === 0 || this.page + 1 === pages) ctx.fillText(`${this.page + 1} / ${pages}`, this.page ? 384 : 128, 590, 220)
    }
    const ready = this.active && (!gallery || !!this.selected)
    button(ready ? 'release grip' : gallery ? 'pick art' : 'build', 24, gallery ? 512 : 0, 512, gallery ? 256 : 512, ready)
    button('exit build', 25, gallery ? 768 : 512, 512, gallery ? 256 : 512)
    if (this.tab !== 'blocks') {
      ctx.fillStyle = white
      if (this.painting) {
        const roller = this.tab === 'roller'
        ctx.fillText(roller ? 'squeeze and roll to buff' : 'touch a wall and squeeze', 512, 203)
        ctx.fillText(roller ? 'repeat for cover - X clears' : 'hold for drips - X clears', 512, 278)
        ctx.fillText('Tag Run - left trigger saves + jumps', 512, 353, 940)
        if (this.tag) button(this.tag, prev + 2, 0, 384, 1024, true)
        else ctx.fillText('exit discards unsaved ink', 512, 462)
      } else if (!gallery) {
        ctx.fillText('point at an image or NFT', 512, 214)
        ctx.fillText('hold right trigger to move', 512, 287)
        ctx.fillText('spread both grips to resize', 512, 360)
        ctx.fillStyle = mint
        ctx.fillText('release trigger to place', 512, 448)
      } else if (this.status) ctx.fillText(this.status, 512, 336, 940)
      else
        this.images.forEach((image, i) => {
          const x = (i % 4) * 256
          const y = 128 + (i >> 2) * 192
          const nft = this.nfts[this.page * pageSize + i]
          ctx.fillStyle = this.selected?.image === image ? mint : this.hover === i ? white : grey
          ctx.fillRect(x + 8, y + 6, 240, 180)
          ctx.fillStyle = black
          ctx.fillRect(x + 14, y + 12, 228, 134)
          if (image.naturalWidth) {
            const s = Math.min(228 / image.naturalWidth, 134 / image.naturalHeight)
            const w = s * image.naturalWidth,
              h = s * image.naturalHeight
            ctx.drawImage(image, x + 128 - w / 2, y + 79 - h / 2, w, h)
          }
          ctx.font = 'bold 27px monospace'
          const name = nft.name || '#' + nft.identifier
          ctx.fillText(image.complete && !image.naturalWidth ? 'unavailable' : name.length > 14 ? name.slice(0, 12) + '..' : name, x + 128, y + 176, 220)
        })
      this.texture.update()
      return
    }
    const size = this.atlas.naturalWidth / 4
    for (let i = 0; i < 24; i++) {
      const x = (i % 8) * 128
      const y = 128 + Math.floor(i / 8) * 128
      const w = 128
      const selected = i === this.tile || i === 16 + this.tint
      ctx.fillStyle = i === this.hover ? white : selected ? mint : grey
      ctx.fillRect(x + 8, y + 8, w - 16, 112)
      const inset = selected || i === this.hover ? 20 : 11
      ctx.fillStyle = i >= 16 && i < 24 ? this.colors[i - 16] : black
      ctx.fillRect(x + inset, y + inset, w - inset * 2, 128 - inset * 2)
      if (i === 1 || (i < 16 && !size)) {
        ctx.fillStyle = white
        ctx.font = 'bold 40px monospace'
        ctx.fillText(i === 1 ? 'glass' : String(i + 1), x + w / 2, y + 78, w - 48)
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
    for (const image of this.images) image.onload = image.onerror = null
    this.mesh.dispose(false, true)
  }
}
