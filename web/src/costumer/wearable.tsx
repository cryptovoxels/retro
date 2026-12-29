import { Component } from 'preact'
import { placeWearable } from '../../../common/helpers/utils'
import { VoxImporter } from '../../../common/vox-import/vox-import'
import { PanelType } from '../components/panel'
import { app } from '../state'
import { Attachment } from './index'

interface Props {
  attachment: Attachment
  selected: boolean
  scene: BABYLON.Scene | null
  gizmoManager?: BABYLON.GizmoManager | null
  onSelect?: (evt: BABYLON.ActionEvent) => void
  onLoad?: (uuid: string, mesh: BABYLON.Mesh) => void
  data?: ArrayBuffer
  onError?: () => void
}

interface State {
  attached?: boolean
}

let selectionBoxMat: BABYLON.StandardMaterial | null = null

function getSelectionBoxMat(scene: BABYLON.Scene): BABYLON.StandardMaterial {
  if (!selectionBoxMat || selectionBoxMat.getScene() !== scene) {
    selectionBoxMat = new BABYLON.StandardMaterial('selection-box-mat', scene)
    selectionBoxMat.diffuseColor.set(0.9, 0.0, 0.6)
    // selectionBoxMat.emissiveColor.set(0.7, 0.7, 0.7)
  }

  return selectionBoxMat
}

function createBoxFrame(name: string, w: number, h: number, d: number, b: number, scene: BABYLON.Scene): BABYLON.Mesh {
  const hw = w / 2,
    hh = h / 2,
    hd = d / 2
  const edges: BABYLON.Mesh[] = []

  // 4 edges along X
  for (const [y, z] of [
    [-hh, -hd],
    [-hh, hd],
    [hh, -hd],
    [hh, hd],
  ] as [number, number][]) {
    const e = BABYLON.MeshBuilder.CreateBox('e', { width: w, height: b, depth: b }, scene)
    e.position.set(0, y, z)
    edges.push(e)
  }
  // 4 edges along Y
  for (const [x, z] of [
    [-hw, -hd],
    [-hw, hd],
    [hw, -hd],
    [hw, hd],
  ] as [number, number][]) {
    const e = BABYLON.MeshBuilder.CreateBox('e', { width: b, height: h, depth: b }, scene)
    e.position.set(x, 0, z)
    edges.push(e)
  }
  // 4 edges along Z
  for (const [x, y] of [
    [-hw, -hh],
    [-hw, hh],
    [hw, -hh],
    [hw, hh],
  ] as [number, number][]) {
    const e = BABYLON.MeshBuilder.CreateBox('e', { width: b, height: b, depth: d }, scene)
    e.position.set(x, y, 0)
    edges.push(e)
  }

  const merged = BABYLON.Mesh.MergeMeshes(edges, true, true)!
  merged.name = name
  return merged
}

export class Wearable extends Component<Props, State> {
  mesh: BABYLON.Mesh | null = null
  origin: BABYLON.TransformNode | null = null
  selectionBox: BABYLON.Mesh | null = null
  private model?: BABYLON.Mesh
  private controller = new AbortController()

  constructor(props: Props) {
    super(props)

    this.state = { attached: false }
  }

  private get scene() {
    return this.props.scene
  }

  private get avatar() {
    if (!this.scene) return null
    return this.scene.getMeshByName('avatar') as BABYLON.Mesh
  }

  private get skeleton() {
    return this.avatar?.skeleton ?? null
  }

  private get voxUrl() {
    return `/api/collectibles/${this.props.attachment.wid}/vox`
  }

  private bone(bone: string): BABYLON.Bone | null {
    if (!this.skeleton) return null

    const lower = bone.toLowerCase()
    const found = this.skeleton.bones.find((b) => b.name.toLowerCase() === lower)

    if (!found) {
      console.error(`Bad bone name "${bone}"`)
      return null
    }

    return found
  }

  private focus(on: boolean) {
    if (on) {
      this.showSelectionBox()
    } else {
      this.selectionBox?.dispose()
      this.selectionBox = null
    }

    if (this.props.gizmoManager) {
      this.props.gizmoManager.attachToMesh(on ? this.mesh : null)
    }
  }

  private showSelectionBox() {
    if (!this.model || !this.scene) return
    this.selectionBox?.dispose()

    const bb = this.model.getBoundingInfo().boundingBox
    const size = bb.maximum.subtract(bb.minimum)
    const center = bb.minimum.add(size.scale(0.5))

    this.selectionBox = createBoxFrame('selection-box', size.x, size.y, size.z, 0.5, this.scene)
    this.selectionBox.parent = this.model
    this.selectionBox.position.copyFrom(center)
    this.selectionBox.material = getSelectionBoxMat(this.scene)
    this.selectionBox.isPickable = false
    this.selectionBox.renderingGroupId = 1
  }

  async componentDidMount() {
    if (!this.scene || !this.props.attachment.wid) return
    const importer = new VoxImporter()
    importer.initialize(this.scene)
    const { signal } = this.controller
    try {
      this.model = await importer.import(this.props.data ?? this.voxUrl, { invertX: false, signal })
    } catch {
      if (!signal.aborted && this.props.onError) return this.props.onError()
      if (!signal.aborted) app.showSnackbar('Could not load wearable', PanelType.Warning)
      return
    }
    // Keep the importer's voxel scale out of the editable gizmo transform.
    this.origin = new BABYLON.TransformNode('Node/wearable', this.scene)
    this.mesh = new BABYLON.Mesh('wearable-transform', this.scene)
    this.mesh.parent = this.origin
    this.model.parent = this.mesh
    this.model.applyFog = false
    this.model.id = this.props.attachment.wid
    this.model.actionManager = new BABYLON.ActionManager(this.scene)

    if (this.props.onSelect) {
      this.model.actionManager.registerAction(new BABYLON.ExecuteCodeAction(BABYLON.ActionManager.OnPickUpTrigger, this.props.onSelect))
    }

    // proxy the mesh with transform node
    const bone = this.bone(this.props.attachment.bone)

    if (bone && this.avatar) {
      this.origin.attachToBone(bone, this.avatar)
    }

    this.setTransform()
    if (this.props.selected) this.focus(true)

    if (this.props.onLoad && this.props.attachment.wid) {
      this.props.onLoad(this.props.attachment.wid, this.model)
    }
  }

  componentWillUnmount() {
    this.controller.abort()
    this.selectionBox?.dispose()
    this.mesh?.dispose(false, true)
    this.origin?.dispose()
  }

  componentDidUpdate(prevProps: Props) {
    if (this.origin && this.avatar && prevProps.attachment.bone !== this.props.attachment.bone) {
      const bone = this.bone(this.props.attachment.bone)

      if (bone) {
        this.origin.attachToBone(bone, this.avatar)
      }
    }

    // update mesh from state
    this.setTransform()

    if (this.mesh && prevProps.selected !== this.props.selected) {
      this.focus(this.props.selected)
    }
  }

  private setTransform() {
    if (!this.mesh) {
      return
    }
    placeWearable(this.mesh, this.props.attachment)
  }

  render() {
    return null
  }
}
