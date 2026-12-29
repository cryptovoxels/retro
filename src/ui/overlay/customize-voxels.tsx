import { debounce } from 'lodash'
import { Component } from 'preact'
import { blocks, defaultColors } from '../../../common/content/blocks'
import { tilesetRuntimeUrl } from '../../../common/helpers/parcel-compile'
import { contentName } from '../../../common/helpers/ugc-upload-keys'
import { uploadParcelBytes } from '../../../common/helpers/upload-media'
import { PanelType } from '../../../web/src/components/panel'
import { Spinner } from '../../../web/src/spinner'
import { app } from '../../../web/src/state'
import type Parcel from '../../parcel'
import { SelectionMode } from '../../tools/voxel'

const DEFAULT_TILESET = '/textures/atlas-ao.png?voxelscom'
const { setTimeout } = window

interface Props {
  parcel: Parcel
  bar?: boolean
}

interface State {
  palette: string[] | undefined
  dragOverIndex?: number | null
  uploading: boolean
  reloading?: boolean
  texture: number
  tint: number
}

export default class CustomizeVoxels extends Component<Props, State> {
  dragOverTimer: number | undefined
  textureObserver: any = null
  tilesetObserver: any = null

  setColor = (index: number, value: string) => {
    const palette = this.palette.slice()
    palette[index] = value
    this.setState({ palette })
    this.props.parcel.applyPaletteLive(palette)
    this.commitPalette()
  }

  commitPalette = debounce(() => {
    this.props.parcel.setPalette(this.state.palette)
  }, 200)

  constructor(props: Props) {
    super(props)
    this.state = {
      palette: props.parcel.palette || defaultColors,
      uploading: false,
      texture: window.ui?.voxelTool.texture ?? 0,
      tint: window.ui?.voxelTool.tint ?? 0,
    }
  }

  get tileUploader(): HTMLInputElement | null {
    return document.querySelector('.CustomizeVoxels input[type=file].tile-uploader')
  }

  get tilesetUrl() {
    const { tileset } = this.props.parcel
    return tileset ? tilesetRuntimeUrl(tileset) : DEFAULT_TILESET
  }

  get palette() {
    if (!this.state.palette) {
      return defaultColors
    }
    if (!Array.isArray(this.state.palette)) {
      return defaultColors
    }
    if (this.state.palette.length !== defaultColors.length) {
      return defaultColors
    }
    return this.state.palette || defaultColors
  }

  setStateAsync(state: Partial<State>): Promise<void> {
    return new Promise((resolve) => {
      this.setState(state, resolve)
    })
  }

  componentDidMount() {
    this.tilesetObserver = this.props.parcel.onTileSetUpdate.add(() => this.forceUpdate())
    this.textureObserver =
      window.ui?.voxelTool.onCurrentTextureTintUpdate.add(({ texture, tint }) => {
        this.setState({ texture, tint })
      }) ?? null
  }

  componentWillUnmount() {
    this.commitPalette.flush()
    this.tilesetObserver?.remove()
    this.textureObserver?.remove()
    this.textureObserver = null
  }

  updatePalette() {
    this.props.parcel.setPalette(this.state.palette)
  }

  selectTexture(index: number) {
    if (!window.ui) return
    window.ui.voxelTool.texture = index
    this.setState({ texture: index })
  }

  selectTint(index: number) {
    if (!window.ui) return
    window.ui.voxelTool.tint = index
    this.setState({ tint: index })
  }

  onSlotClick(index: number, e: MouseEvent) {
    if (e.shiftKey || index === this.state.texture) {
      this.uploadTexture(index)
      return
    }
    this.selectTexture(index)
  }

  onTintClick(index: number, e: MouseEvent) {
    this.selectTint(index)
  }

  uploadTexture(index: number) {
    if (index === 1) {
      alert("Currently you can't replace default glass texture.")
      return
    }
    const input = this.tileUploader
    if (!input || this.state.uploading) return
    input.value = ''
    input.onchange = () => this.replaceTexture(index, input.files?.[0])
    input.click()
  }

  resetTileSet() {
    if (confirm('Would you like to reset the voxel textures to default? Any custom textures will be lost.')) {
      this.props.parcel.setTileset(false)
    }
  }

  async resetPalette() {
    if (confirm('Would you like to reset the tints to default? Any custom tints will be lost.')) {
      await this.setStateAsync({ palette: defaultColors, reloading: true })
      this.updatePalette()

      // I'm not sure why resetting the palette resets the tileset, but i am too scared to change now (stig)
      this.props.parcel.resetTileSet()

      setTimeout(() => {
        this.setState({ reloading: false })
      }, 1000)
    }
  }

  async replaceTexture(index: number, file?: File | null) {
    if (!file || this.state.uploading) return
    const { parcel } = this.props
    const { id, tileset } = parcel
    const url = URL.createObjectURL(file)
    this.setState({ uploading: true, dragOverIndex: null })
    try {
      const atlas = new Image()
      atlas.crossOrigin = 'anonymous'
      atlas.src = this.tilesetUrl
      const tile = new Image()
      tile.src = url
      await Promise.all([atlas.decode(), tile.decode()])

      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1024
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(atlas, 0, 0, 1024, 1024)
      const slot = (index + 1) % 16
      const x = (slot % 4) * 256
      const y = Math.floor(slot / 4) * 256
      ctx.clearRect(x, y, 256, 256)
      // Bleed past the tile edges for mipmaps.
      for (let i = 16; i > 0; i--) {
        ctx.drawImage(tile, x + 64 - i, y + 64 - i, 128 + i * 2, 128 + i * 2)
      }

      if (typeof id !== 'number' || parcel.localOnly) {
        parcel.setTileset(canvas.toDataURL())
        return
      }
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!png) throw new Error()
      const bytes = new Uint8Array(await png.arrayBuffer())
      const result = await uploadParcelBytes(id, (await contentName(bytes)) + '.png', bytes, 'image/png')
      if (!result.success) return app.showSnackbar(result.error, PanelType.Danger)
      if (parcel.tileset !== tileset) return app.showSnackbar('Textures changed while saving. Try again.', PanelType.Danger)
      parcel.setTileset(result.location)
    } catch {
      app.showSnackbar('Could not save the voxel texture. Try again.', PanelType.Danger)
    } finally {
      URL.revokeObjectURL(url)
      this.setState({ uploading: false })
    }
  }

  dragOver(index: number, e: DragEvent) {
    clearTimeout(this.dragOverTimer)
    this.setState({ dragOverIndex: index })
    e.preventDefault()
  }

  dragLeave() {
    // stop jank when hovering over "Replace" text using delay
    clearTimeout(this.dragOverTimer)
    this.dragOverTimer = setTimeout(() => {
      this.setState({ dragOverIndex: null })
    }, 200)
  }

  dragEnd() {
    this.setState({ dragOverIndex: null })
  }

  async onDrop(idx: number, e: DragEvent) {
    e.preventDefault()

    if (idx === 1) {
      alert("Currently you can't replace default glass texture.")
      return
    }

    const base64 = e.dataTransfer?.getData('text/plain')
    let file
    if (base64) {
      file = await dataUrlToFile(base64, 'tile-' + idx + '.png')
    } else {
      file = e.dataTransfer?.items[0].getAsFile()
    }
    this.replaceTexture(idx, file)
  }

  render() {
    if (this.state.reloading) {
      return (
        <div class="CustomizeVoxels">
          <p>Please wait...</p>
        </div>
      )
    }

    const tint = this.state.tint || 0
    const images = blocks.map((b, index) => {
      const j = (index + 1) % 16
      const y = Math.floor(j / 4)
      const x = j % 4

      const backgroundPositionX = -x * 96 - 24 + 'px'
      const backgroundPositionY = -y * 96 - 24 + 'px'

      const glass = index === 1

      const style = {
        backgroundPositionX,
        backgroundPositionY,
        backgroundImage: `url(${this.tilesetUrl})`,
        backgroundColor: this.palette[tint],
      }

      const classes = [index === this.state.texture && 'selected', this.state.dragOverIndex === index && 'dragOver'].filter(Boolean).join(' ')
      const tile = glass ? <img className="tile" src="/images/glass.png" /> : <div className="tile" style={style} />

      if (this.props.bar) {
        return (
          <div class={classes} title="Build" onClick={() => window.ui?.activateVoxelTool(SelectionMode.Add, { texture: index })}>
            {tile}
          </div>
        )
      }

      return (
        <div
          title="Click to select. Shift-click to upload."
          class={classes}
          onDrop={(e) => this.onDrop(index, e)}
          onDragOver={(e) => this.dragOver(index, e)}
          onDragLeave={() => this.dragLeave()}
          onDragEnd={() => this.dragEnd()}
          onClick={(e) => this.onSlotClick(index, e)}
        >
          {tile}
        </div>
      )
    })

    if (this.props.bar) {
      return (
        <div class="CustomizeVoxels build-bar">
          <div class="textures">{images}</div>
          <div class="tints">
            {this.palette.map((background, index) => (
              <span class={index === tint ? 'selected' : undefined}>
                <button title="Tint" style={{ background }} onClick={() => this.selectTint(index)} />
              </span>
            ))}
            <button onClick={() => window.ui?.activateVoxelTool(SelectionMode.Paint, { fixedMode: true })}>Paint</button>
            <button onClick={() => window.ui?.activateVoxelTool(SelectionMode.Remove, { fixedMode: true })}>Erase</button>
            <button onClick={() => window.ui?.setPane('voxels')}>Edit</button>
            <button onClick={() => window.ui?.exitVoxels()}>Exit</button>
          </div>
        </div>
      )
    }

    const tintEditors = this.palette.map((color, idx) => {
      return (
        <span class={idx === tint ? 'selected' : undefined} title="Click to select. Shift-click to change." onClick={(e) => this.onTintClick(idx, e)}>
          <TintColorInput color={color} idx={idx} setColor={(id, c) => this.setColor(id, c)} onPick={(e) => this.onTintClick(idx, e)} />
        </span>
      )
    })

    return (
      <div class="CustomizeVoxels">
        <button type="button" title="Exit voxel editing" style="float:right" onClick={() => window.ui?.exitVoxels()}>
          exit
        </button>
        <button title="Click to reset the voxel textures to default" style="float:right" disabled={this.state.uploading} onClick={() => this.resetTileSet()}>
          Reset
        </button>
        <h4>Voxels</h4>
        <small>
          Click a slot to select. Click it again (or shift-click / drop a file) to upload a <strong>voxel texture</strong>.
        </small>
        <div className="textures">
          <input style="display: none;" type="file" class="tile-uploader" accept="image/*" />
          {images}
        </div>
        {this.state.uploading && (
          <div>
            <Spinner size={16} />
            Saving...
          </div>
        )}
        <h4>Voxel tints</h4>
        <small>Click a tint to change its color.</small>
        <div className="tints">
          {tintEditors}{' '}
          <button title="Click to reset the tints to default" style="float:right" onClick={() => this.resetPalette()}>
            Reset
          </button>
        </div>
      </div>
    )
  }
}

export const TintColorInput = ({ idx, color, setColor, onPick }: { idx: number; color: string; setColor: (id: number, col: string) => void; onPick?: (e: MouseEvent) => void }) => {
  return <input className="tint" type="color" onClick={onPick} onInput={(e) => setColor(idx, e.currentTarget.value)} value={color} />
}

export async function dataUrlToFile(dataUrl: string, fileName: string): Promise<File> {
  const res: Response = await fetch(dataUrl)
  const blob: Blob = await res.blob()
  return new File([blob], fileName, { type: 'image/png' })
}
