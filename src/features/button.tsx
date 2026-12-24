import { defaultColors } from '../../common/content/blocks'
import { voxImporter } from '../../common/vox-import/vox-import'
import { Feature3D, FeatureEvent } from './feature'
import { Advanced, FeatureEditor, FeatureEditorProps, FeatureID, Hyperlink, Sound, Toolbar } from '../ui/features'
import { isURL, tidyURL } from '../utils/helpers'
import { ButtonRecord } from '../../common/messages/feature'
import { FeatureMetadata, FeatureTemplate } from './_metadata'
import { Position, Rotation, Scale, Behaviours, EditorProps } from '../../web/src/components/editor'
import { ColorInput } from '../../web/src/components/ColorInput'

const theme = typeof document !== 'undefined' && document.body ? getComputedStyle(document.body) : undefined
const face = theme?.getPropertyValue('--bg').trim() || defaultColors[2]
const ink = theme?.getPropertyValue('--fg').trim() || defaultColors[0]
const maxSize = 60
const font = (size = maxSize) => `bold ${size}px "Source Code Pro", monospace`

export default class Button extends Feature3D<ButtonRecord> {
  static metadata: FeatureMetadata = {
    title: 'Button',
    subtitle: 'run a script or open a link',
    type: 'button',
    image: '/icons/button.png',
  }

  static template: FeatureTemplate = {
    type: 'button',
    scale: [0.63, 0.63, 0.63],
    label: 'Press',
  }

  whatIsThis() {
    return <label>Click or tap to run a behaviour, open a link, or both.</label>
  }

  get isInteract() {
    return true
  }

  shouldBeInteractive() {
    return true
  }

  nudge() {
    return null
  }

  get website() {
    const link = tidyURL(this.description.link)
    return link && /^https?:\/\//i.test(link) && isURL(link) ? link : ''
  }

  async generate() {
    const { label, color } = this.description
    const { signal } = this.abortController
    if (label != null) {
      await document.fonts?.load(font()).catch(() => {})
      if (signal.aborted) return
      this.mesh = this.labelMesh(label.trim() || 'Press')
    } else {
      const tint = color === 'blue' || color === 'green' || color === 'white' ? color : 'red'
      this.mesh = await voxImporter().import(`${process.env.ASSET_PATH}/models/button-${tint}.vox`, { signal })
      this.mesh.id = this.uniqueEntityName('mesh')
      if (this.mesh.material instanceof BABYLON.StandardMaterial) this.mesh.material.emissiveColor.setAll(0.4)
    }
    this.setCommon()
    this.addEvents()
  }

  private labelMesh(text: string) {
    // The top 192 pixels are the face. The remaining strip wraps the four sides.
    const texture = new BABYLON.DynamicTexture(this.uniqueEntityName('texture'), { width: 512, height: 256 }, this.scene, true)
    const ctx = texture.getContext() as CanvasRenderingContext2D
    ctx.fillStyle = defaultColors[2]
    ctx.fillRect(0, 0, 512, 256)
    ctx.fillStyle = this.description.background || face
    ctx.fillRect(8, 8, 496, 176)
    ctx.fillRect(0, 192, 512, 40)
    ctx.globalAlpha = 0.2
    ctx.fillStyle = defaultColors[0]
    ctx.fillRect(8, 8, 496, 8)
    ctx.fillRect(8, 16, 8, 160)
    ctx.fillStyle = defaultColors[2]
    ctx.globalAlpha = 0.5
    ctx.fillRect(0, 192, 512, 40)
    ctx.fillRect(8, 176, 496, 8)
    ctx.fillRect(496, 16, 8, 160)
    ctx.globalAlpha = 1

    const link = this.website
    ctx.fillStyle = this.description.textColor || ink
    const width = link ? 332 : 424
    ctx.font = font()
    const length = ctx.measureText(text).width
    if (length > width) ctx.font = font(Math.floor((maxSize * width) / length))
    ctx.textAlign = 'center'
    const { actualBoundingBoxAscent, actualBoundingBoxDescent } = ctx.measureText(text)
    ctx.fillText(text, link ? 212 : 256, 96 + (actualBoundingBoxAscent - actualBoundingBoxDescent) / 2, width)
    if (link) {
      ctx.fillRect(408, 64, 56, 12)
      ctx.fillRect(452, 76, 12, 44)
      for (let i = 0; i < 7; i++) ctx.fillRect(400 + i * 8, 116 - i * 8, 16, 16)
    }
    texture.update()

    const faceUV = Array(6).fill(new BABYLON.Vector4(0, 0, 1, 0.25))
    faceUV[4] = new BABYLON.Vector4(0, 0.25, 1, 1)
    const mesh = BABYLON.MeshBuilder.CreateBox(this.uniqueEntityName('mesh'), { width: 1.28, height: 0.16, depth: 0.48, faceUV, wrap: true, topBaseAt: 1 }, this.scene)
    mesh.bakeTransformIntoVertices(BABYLON.Matrix.Translation(0, 0.08, 0))
    const material = new BABYLON.StandardMaterial(this.uniqueEntityName('material'), this.scene)
    material.disableLighting = true
    material.emissiveTexture = texture
    material.freeze()
    mesh.material = material
    return mesh
  }

  onClick(event: FeatureEvent) {
    if (this.mesh) {
      const y = this.scale.y
      this.scene.stopAnimation(this.mesh)
      BABYLON.Animation.CreateAndStartAnimation('button-press', this.mesh, 'scaling.y', 60, 10, y * 0.7, y, BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT)
    }
    const sound = Number(this.description.soundId)
    if (Number.isInteger(sound) && sound >= 0) this.playSound(sound)
    this.behaviours?.dispatch(this.uuid, 'click', event)
    const link = this.website
    if (link) this.onClickLink(link)
  }

  toString() {
    return this.description.label?.trim() || `[${this.description.color || 'red'} button]`
  }
}

class Editor extends FeatureEditor<Button> {
  constructor(props: FeatureEditorProps<Button>) {
    super(props)

    const { color, label, background, textColor } = props.feature.description
    this.state = { color, labelled: label != null, label: label ?? 'Press', background, textColor }
  }

  componentDidUpdate() {
    this.merge({
      color: this.state.color,
      label: this.state.labelled ? this.state.label : null,
      background: this.state.background,
      textColor: this.state.textColor,
    })
  }

  render() {
    return (
      <section>
        <Toolbar feature={this.props.feature} scene={this.props.scene} />
        <EditorProps>
          {/* keys are provided so that the getState in the component is reset after gizmo is used */}
          <Position feature={this.props.feature} key={this.props.feature.position.toString()} />
          <Scale feature={this.props.feature} key={this.props.feature.scale.toString()} />
          <Rotation feature={this.props.feature} key={this.props.feature.rotation.toString()} />

          <div className="f">
            <label>Style</label>
            <select value={this.state.labelled ? 'label' : 'vox'} onChange={(e) => this.setState({ labelled: e.currentTarget.value === 'label' })}>
              <option value="label">Label</option>
              <option value="vox">Vox</option>
            </select>
          </div>
          {this.state.labelled ? (
            <>
              <div className="f">
                <label>Label</label>
                <input type="text" value={this.state.label} maxLength={24} placeholder="Press" onInput={(e) => this.setState({ label: e.currentTarget.value })} />
              </div>
              <div className="f">
                <label htmlFor="button-color">Button color</label>
                <ColorInput id="button-color" color={this.state.background || face} onColorSelect={(background) => this.setState({ background })} />
              </div>
              <div className="f">
                <label htmlFor="text-color">Text color</label>
                <ColorInput id="text-color" color={this.state.textColor || ink} onColorSelect={(textColor) => this.setState({ textColor })} />
              </div>
            </>
          ) : (
            <div className="f">
              <label>Color</label>
              <select value={this.state.color || 'red'} onChange={(e) => this.setState({ color: e.currentTarget.value })}>
                <option value="red">Red</option>
                <option value="green">Green</option>
                <option value="blue">Blue</option>
                <option value="white">White</option>
              </select>
            </div>
          )}
          <Hyperlink feature={this.props.feature} />
          <Behaviours feature={this.props.feature} />
          <Advanced>
            <FeatureID feature={this.props.feature} />
            <Sound feature={this.props.feature} />
          </Advanced>
        </EditorProps>
      </section>
    )
  }
}

Button.Editor = Editor
