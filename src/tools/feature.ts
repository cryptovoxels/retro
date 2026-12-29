import { v7 as uuid } from 'uuid'
import { signal } from '@preact/signals'
import { CollidableFeatureRecord } from '../../common/messages/feature'
import { currentVersion } from '../../common/version'
import { PanelType } from '../../web/src/components/panel'
import { app } from '../../web/src/state'
import Avatar from '../avatar'
import Connector from '../connector'
import Controls from '../controls/controls'
import { FeatureTemplate } from '../features/_metadata'
import type { createFeature as _createFeature } from '../features/create'
import { getAxes } from '../features/create'
import { AbstractMeshExtended, default as Feature, Feature2D, getMeshReplicaTransform, default as MeshedFeature, MeshExtended } from '../features/feature'
import Group from '../features/group'
import { boundingBoxOfMesh } from '../features/utils/bounding-box'
import type Grid from '../grid'
import type Parcel from '../parcel'
import { User } from '../user'
import type { Tool } from '../user-interface'
import { distanceToAABB } from '../utils/boundaries'
import { getTransformVectorsRelativeToNode } from '../utils/feature'
import { cameraPosition } from '../utils/camera'
import { hasPointerLock } from '../../common/helpers/ui-helpers'
import { isFlatWallFeature } from './flat-wall'
import { hasGizmos } from './gizmos'

const OVERSIZE = 0.01
const highlightScale = new BABYLON.Vector3()
const highlightRot = new BABYLON.Quaternion()
const highlightPos = new BABYLON.Vector3()

const SELECTION_COLORS = {
  inside: {
    fill: new BABYLON.Color3(0, 0.5, 1),
    edges: new BABYLON.Color4(0, 0.5, 1, 0.9),
  },
}

export type FeatureSelectionMode = 'inspect' | 'edit' | 'add' | 'move'

interface Selection {
  position?: BABYLON.Vector3
  bounds?: BABYLON.BoundingBox
  look?: BABYLON.BoundingBox
  feature?: MeshedFeature
  featureTemplate?: FeatureTemplate
  parcel?: Parcel
  mode?: FeatureSelectionMode
  axes?: Array<BABYLON.Vector3>
}

const centreOfPositions = (positions: Array<Array<number>>): BABYLON.Vector3 => {
  const p =
    positions.length === 1
      ? positions[0]
      : positions
          .reduce(
            (accumulator, position) => {
              position.forEach((coordinate, i) => {
                accumulator[i].push(coordinate)
              })
              return accumulator
            },
            [[], [], []] as [number[], number[], number[]],
          )
          .map((coordinateCollection) => {
            return (Math.max(...coordinateCollection) + Math.min(...coordinateCollection)) / 2
          })

  return new BABYLON.Vector3(...p)
}

export default class FeatureTool implements Tool {
  scene: BABYLON.Scene
  parent: BABYLON.Nullable<BABYLON.TransformNode>
  grid: Grid
  selection: Selection
  secondarySelection: Record<string, BABYLON.AbstractMesh>

  secondarySelectionMaterial: BABYLON.StandardMaterial
  enabled = signal(false)
  connector: Connector
  controls: Controls
  user: User

  spawnPoint: BABYLON.Vector3 = BABYLON.Vector3.Zero()
  spawnRotation: BABYLON.Vector3 = BABYLON.Vector3.Zero()
  lastPick: BABYLON.PickingInfo | null = null
  spawnFeatureLoadingMesh: BABYLON.Mesh | null = null
  overrideOnClick: (() => void) | undefined = undefined
  clickAction: any
  selector: BABYLON.Mesh

  private pointerObs: BABYLON.Observer<BABYLON.PointerInfo> | null = null

  onFeatureAdded: BABYLON.Observable<void> = new BABYLON.Observable()
  featureLoadingMaterial: BABYLON.StandardMaterial = null!

  constructor(
    scene: BABYLON.Scene,
    parent: BABYLON.Nullable<BABYLON.TransformNode>,
    grid: Grid,
    controls: Controls,
    connector: Connector,
    private readonly createFeature: typeof _createFeature,
  ) {
    this.scene = scene
    this.parent = parent
    this.grid = grid
    this.controls = controls
    this.connector = connector
    this.user = controls.user

    // this.spawnPoint
    // this.spawnRotation

    // No default block
    this.selection = {}

    this.selector = BABYLON.MeshBuilder.CreateBox('feature/selector', { size: 1 }, this.scene)
    // this.selector.parent = parent
    this.selector.enableEdgesRendering()
    this.selector.edgesWidth = 0.5
    this.selector.edgesColor = SELECTION_COLORS.inside.edges
    this.selector.isPickable = false

    const selectorMaterial = new BABYLON.StandardMaterial('feature/feature', this.scene)
    selectorMaterial.alpha = 0

    this.selector.material = selectorMaterial
    this.selector.visibility = 0

    this.createFeatureLoadingMesh()

    this.secondarySelection = {}
    this.secondarySelectionMaterial = new BABYLON.StandardMaterial('feature/feature', this.scene)
    this.secondarySelectionMaterial.emissiveColor = SELECTION_COLORS.inside.fill
    this.secondarySelectionMaterial.alpha = 0.2
    this.secondarySelectionMaterial.blockDirtyMechanism = true

    // Bind to the object so that this can be passed directly to Bablyon observable
    this.onPointerObservable = this.onPointerObservable.bind(this)
  }

  get parcel(): Parcel | undefined {
    return this.grid.nearestEditableParcel()
  }

  get ui() {
    return window.ui
  }

  get main() {
    return window.main
  }

  setSecondarySelection = (features: Array<MeshedFeature>) => {
    this.disposeIrrelevantSecondarySelectors(features)
    this.createMissingSecondarySelectors(features)
  }

  disposeIrrelevantSecondarySelectors = (features: Array<MeshedFeature>) => {
    const featuresUUIDs = features.map((feature) => feature.uuid)
    Object.keys(this.secondarySelection).forEach((uuid) => {
      if (!featuresUUIDs.includes(uuid)) {
        this.secondarySelection[uuid].dispose()
        delete this.secondarySelection[uuid]
      }
    })
  }

  createMissingSecondarySelectors = (features: Array<MeshedFeature>) => {
    features.forEach((feature) => {
      if (!this.secondarySelection[feature.uuid]) {
        this.createSecondarySelector(feature)
      }
    })
  }

  createSecondarySelector = (feature: MeshedFeature) => {
    const boundingBox = feature.boundingBox
    if (!boundingBox) return

    const secondarySelector = BABYLON.MeshBuilder.CreateBox(`feature/secondary-selector-${feature.uuid}`, { size: 1 }, this.scene)
    secondarySelector.parent = this.parent
    secondarySelector.enableEdgesRendering()
    secondarySelector.edgesWidth = 0.3
    secondarySelector.edgesColor = SELECTION_COLORS.inside.edges
    secondarySelector.isPickable = false
    secondarySelector.material = this.secondarySelectionMaterial
    secondarySelector.visibility = 1

    secondarySelector.position.copyFrom(boundingBox.centerWorld.subtract(this.parent?.position || BABYLON.Vector3.Zero()))

    secondarySelector.scaling
      .copyFrom(boundingBox.maximumWorld)
      .subtractInPlace(boundingBox.minimumWorld)
      .addInPlace(new BABYLON.Vector3(OVERSIZE, OVERSIZE, OVERSIZE))

    secondarySelector.rotation.set(0, 0, 0)
    this.secondarySelection[feature.uuid] = secondarySelector
  }

  setMode = (mode: FeatureSelectionMode) => {
    this.selection.look = undefined
    this.selection.mode = mode
  }

  setModeAdd = (featureOrFeatureTemplate: MeshedFeature | FeatureTemplate) => {
    let feature: MeshedFeature | undefined = undefined
    let featureTemplate: FeatureTemplate
    // Check if argument is a feature, if it is, we grab the template from it
    if (featureOrFeatureTemplate instanceof MeshedFeature) {
      const isChildOfGroup = !!featureOrFeatureTemplate.group

      featureTemplate = templateFromFeature(
        // At this point we have copied a feature because we have a feature instance instead of a template;
        // If the feature is inside a group, dont preserve groupId and position.
        // also worth mentioning: 'move' and 'edit' don't call setModeAdd
        isChildOfGroup
          ? {
              preserveGroupId: false,
              preservePosition: false,
            }
          : undefined,
      )(featureOrFeatureTemplate)
      feature = featureOrFeatureTemplate
    } else {
      featureTemplate = featureOrFeatureTemplate
    }
    const axes = getAxes(featureTemplate.type)
    // At this point, featureTemplate is always set, whereas feature is either undefined or feature
    this.selection = { mode: 'add', featureTemplate, axes, feature, bounds: placementBounds(feature) }
  }

  /**
   * Create a loading mesh dedicated to previewing the position of a feature being spawned
   * while the prematureFeature is loading
   */
  private createFeatureLoadingMesh() {
    this.spawnFeatureLoadingMesh = BABYLON.MeshBuilder.CreateBox('feature/spawnFeatureLoadingMesh', { size: 1 }, this.scene)
    this.spawnFeatureLoadingMesh.isVisible = false
    this.spawnFeatureLoadingMesh.isPickable = false

    this.featureLoadingMaterial = new BABYLON.StandardMaterial('feature/featureLoading', this.scene)
    this.featureLoadingMaterial.diffuseColor = new BABYLON.Color3(0.8, 0.8, 0.8)
    this.featureLoadingMaterial.emissiveColor = SELECTION_COLORS.inside.fill
    this.featureLoadingMaterial.alpha = 0.5
    this.spawnFeatureLoadingMesh.material = this.featureLoadingMaterial

    /**
     * Callback dedicated to animating the spawn feature loading mesh (when we're loading the prematureFeature)
     */
    const onAfterRenderAnimatePulse = (mesh: BABYLON.Mesh) => {
      if (mesh && mesh.isVisible) {
        // Simple pulsating effect
        ;(mesh.material as BABYLON.StandardMaterial).diffuseColor = new BABYLON.Color3(0.5, 0.5, 0.5).scale(0.5 + 0.5 * Math.abs(Math.sin(Date.now() * 0.003)))
      }
    }

    this.spawnFeatureLoadingMesh.onAfterRenderObservable.add(onAfterRenderAnimatePulse)
  }

  setModeMove = (feature: MeshedFeature) => {
    const axes = getAxes(feature.type)
    if (feature && feature.mesh && 'isPickable' in feature.mesh) {
      feature.mesh.isPickable = false
    }

    this.selection = { mode: 'move', featureTemplate: undefined, axes, feature, bounds: placementBounds(feature) }
  }

  onPointerObservable(eventData: BABYLON.PointerInfo) {
    // sidebar feature editor owns the mouse (face-drag / corners / click-away). if we keep
    // handling taps here, POINTERTAP after every drag attempt runs onLeftClick -> deactivate()
    // and face-drag feels randomly dead until you re-open the editor enough times.
    if (this.ui?.state?.editor) return

    const pick = this.controls.pickForPointer(eventData.pickInfo) ?? null
    switch (eventData.type) {
      case BABYLON.PointerEventTypes.POINTERMOVE:
        this.onMove(eventData.event, pick)
        break
      case BABYLON.PointerEventTypes.POINTERTAP:
        // Left-click only
        if (eventData.event.button === 0) {
          this.onLeftClick(eventData.event, pick)
        }
        break
    }
  }

  private lockListener = () => {
    if (!hasPointerLock() || this.selection.mode !== 'add') return
    const pick = this.controls.pickForPointer(null)
    if (pick) this.onMove(null!, pick)
  }

  requiresPicking = true

  activate() {
    if (this.pointerObs) return

    const mode = this.selection.mode
    if (mode === 'add' || mode === 'move') {
      this.scene.pointerMovePredicate = isVoxelFieldMesh
    } else {
      this.scene.pointerMovePredicate = (mesh: BABYLON.AbstractMesh) => !!this.meshParcel(mesh) || mesh.name === 'avatar/collider'
    }

    this.scene.skipPointerMovePicking = !this.requiresPicking
    this.enabled.value = true

    this.pointerObs = this.scene.onPointerObservable.add(this.onPointerObservable)
    document.addEventListener('pointerlockchange', this.lockListener)
    this.lockListener()
  }

  deactivate() {
    document.removeEventListener('pointerlockchange', this.lockListener)
    this.scene.skipPointerMovePicking = true
    this.enabled.value = false

    if (this.pointerObs) {
      this.scene.onPointerObservable.remove(this.pointerObs)
      this.pointerObs = null
    }
    this.scene.pointerMovePredicate = this.controls.defaultPointerMovePredicate
    this.unHighlight()

    if (this._prematureFeature) {
      this._prematureFeature.dispose()
      this._prematureFeature?.group?.deleteIfNoChildren()
      this._prematureFeature = null!
    }
    if (this.spawnFeatureLoadingMesh) {
      this.spawnFeatureLoadingMesh!.isVisible = false
      this.spawnFeatureLoadingMesh!.parent = null!
    }
    this.lastPick = null
  }

  /**
   * Return the parcel of the given mesh, if one exists
   * @param mesh Return
   */
  meshParcel(mesh: AbstractMeshExtended): Parcel | undefined {
    if (!mesh.parent) {
      return undefined
    }
    if (mesh.isPickable === false) {
      return undefined
    }
    if (mesh.name === 'feature/selector') {
      return undefined
    }

    if (mesh.feature && mesh.feature.isPickable === false) {
      return undefined
    }

    if (mesh.feature && mesh.feature.type == 'megavox' && !(mesh.feature.description as CollidableFeatureRecord).collidable) {
      // We completely nerf picking of non-collidable megavox
      return undefined
    }
    const parent = mesh.parent as AbstractMeshExtended
    return parent['parcel'] || ((parent.parent && (parent.parent as AbstractMeshExtended)['parcel']) ?? undefined)
  }

  /**
   * Return the avatar of the given mesh, if it is an avatar
   * @param mesh Return
   */
  meshAvatar(mesh: BABYLON.AbstractMesh): Avatar | undefined {
    if (mesh && mesh.metadata?.avatar instanceof Avatar) {
      return mesh.metadata.avatar
    }
  }

  createGroup = async (features: Array<MeshedFeature>) => {
    this.selection.parcel = features[0].parcel
    this.spawnPoint = centreOfPositions(
      features.map((feature) => {
        const ap = feature.absolutePosition
        return ap ? ap.subtract(feature.parcel.transform.absolutePosition).asArray() : feature.tidyPosition
      }),
    )
    this.spawnRotation = new BABYLON.Vector3(0, 0, 0)

    await this.addFeature(Group.template, false, features)
  }
  private _prematureFeature: Feature | null = null
  private async addPrematureFeature(featureTemplate: FeatureTemplate & { uuid?: string }, conserveUuid = false): Promise<void> {
    if (!this.selection.parcel) {
      this.selection.parcel = this.grid.nearestEditableParcel()
    }
    const spawnRotation = this.spawnRotation.asArray() as [number, number, number]

    this.spawnFeatureLoadingMesh!.parent = this.parcel!.transform!

    featureTemplate.position = this.spawnPoint.asArray()
    featureTemplate.rotation = spawnRotation

    const featureUuid = (conserveUuid && featureTemplate.uuid) || uuid()
    const feature: MeshedFeature = this.createFeature(this.scene, this.selection.parcel!, featureUuid, featureTemplate as any)
    this._prematureFeature = feature
    // We disable animations on the premature feature to avoid animations breaking the premature feature preview
    feature.animationDisabled = true
    this.spawnFeatureLoadingMesh!.isVisible = true

    feature
      .generate()
      .then(() => {
        // After generation, hide the loading mesh
        this.spawnFeatureLoadingMesh!.isVisible = false
        this.spawnFeatureLoadingMesh!.parent = null!
        /**
         * Disable picking on the feature being moved while in 'add' mode
         */
        if (feature.mesh) {
          feature.isPickable = false
          if (feature.type === 'button' && this._prematureFeature === feature) this.selection.bounds = placementBounds(feature)
        }
        if (this.lastPick && this.selection.mode === 'add') {
          this.updateSelectorAndSpawnPoint(this.lastPick)
          this.spawnFeatureLoadingMesh?.position.copyFrom(this.selector.position)
          this.spawnFeatureLoadingMesh?.scaling.copyFrom(this.selector.scaling)
          this.spawnFeatureLoadingMesh?.rotation.copyFrom(this.selector.rotation)
          feature.update({
            position: this.spawnPoint.asArray() as [number, number, number],
            rotation: this.spawnRotation.asArray() as [number, number, number],
          })
        }
        this.selector.computeWorldMatrix()
      })
      .catch((err) => {
        console.error('Error generating premature feature:', err)
        this.spawnFeatureLoadingMesh!.isVisible = false
        this.spawnFeatureLoadingMesh!.parent = null!
        feature.dispose()
        this.deactivate()
      })
  }

  async addFeature({ children, ...description }: FeatureTemplate & { uuid?: string; groupId?: string }, conserveUuid = false, members?: Feature[]): Promise<MeshedFeature> {
    const parcel = this.selection.parcel
    if (!parcel) {
      throw new Error('addFeature: no parcel selected')
    }

    // Only the root goes at the cursor. Children already have group-local transforms.
    if (!description.groupId) {
      description.position = this.spawnPoint.asArray()
      description.rotation = this.spawnRotation.asArray() as [number, number, number]
    }
    const featureUuid = (conserveUuid && description.uuid) || uuid()
    const feature = this.createFeature(this.scene, parcel, featureUuid, description as any)

    const selection = this.selection
    const display = selection.look && children && feature instanceof Group
    await feature.generate()
    parcel.featuresList.push(feature)
    const staged = [feature]
    if (display) {
      // Children need the local parent. Don't expose the editor until the group commits.
      let saving = false
      try {
        for (const child of children) staged.push(this.createFeature(this.scene, parcel, uuid(), { ...child, groupId: feature.uuid } as any))
        const loaded = await Promise.allSettled(staged.slice(1).map((piece) => piece.generate()))
        if (loaded.some((r) => r.status === 'rejected') || staged.some((f) => f.disposed || ('loadFailed' in f && f.loadFailed))) throw Error()
        if (selection !== this.selection || !selection.look || !this.grid.isOpen || !parcel.canEdit || !parcel.budget.hasBudgetForFeature(selection.featureTemplate!).pass) throw Error()
        const records = staged.map((item) => ({ ...item.description, version: currentVersion, uuid: item.uuid }))
        if (!parcel.localOnly && typeof parcel.id === 'number') {
          saving = true
          await this.grid.saveLook(parcel.id, feature.uuid, Object.fromEntries(records.map((record) => [record.uuid, record])))
        }
        parcel.features.push(...records)
        parcel.featuresList.push(...staged.slice(1))
      } catch (error) {
        const i = parcel.featuresList.indexOf(feature)
        if (i >= 0) parcel.featuresList.splice(i, 1)
        staged.reverse().forEach((f) => f.dispose())
        if (saving) throw error
        throw Error('Could not place the full look. Check your connection and parcel space, then try again.')
      }
    }
    for (const item of staged) {
      parcel.budget.consume(item)
      if (!display) item.sendToServer()
    }
    if (feature.type === 'lantern') parcel.relight()

    if (feature instanceof Group) {
      if (members) feature.addChildren(members)
      if (children && !display) await Promise.all(children.map((child) => this.addFeature({ ...child, groupId: feature.uuid })))
    }
    if (description.groupId || (display && (selection !== this.selection || !selection.look || feature.disposed))) return feature

    this.selection.feature = feature
    feature.openEditor()

    this.onFeatureAdded.notifyObservers()

    this.updateHighlight()

    return feature
  }

  editFeature(feature?: MeshedFeature) {
    if (feature) {
      const parcel = feature.parcel
      Object.assign(this.selection, { feature, parcel })
    }

    if (this.selection.feature!.parcel?.canEdit) {
      this.selection.feature!.openEditor()
    } else {
      this.selection.feature!.inspect()
    }
  }

  onLeftClick(e: BABYLON.IMouseEvent, pickResult: BABYLON.PickingInfo | null) {
    if (!pickResult) return
    if (this.selection.look) {
      if (!this.updateSelectorAndSpawnPoint(pickResult)) {
        app.showSnackbar('Choose a floor with room for the whole look.', PanelType.Warning)
        return
      }
      if (!this.selection.parcel!.budget.hasBudgetForFeature(this.selection.featureTemplate!).pass) {
        app.showSnackbar('Not enough collectible slots on this parcel.', PanelType.Warning)
        return
      }
    }
    // pickResult pick point is null after voxel edit!

    // As well as picking a feature, you might pick an avatar
    const pickedAvatar = pickResult.pickedMesh && this.meshAvatar(pickResult.pickedMesh)

    this.deactivate()

    if (!!this.overrideOnClick) {
      this.overrideOnClick()
      // cleanup override
      this.overrideOnClick = undefined!
      return
    }

    // Clicking an avatar in edit or inspect mode opens its right-click popup
    if (pickedAvatar && (this.selection.mode === 'inspect' || this.selection.mode === 'edit')) {
      return pickedAvatar.onContextClick()
    }
    // Otherwise use default behaviours
    if (this.selection.mode === 'inspect') {
      if (this.updateSelectorAndSpawnPoint(pickResult)) {
        this.inspectFeature()
      }
    } else if (this.selection.mode === 'edit') {
      if (this.updateSelectorAndSpawnPoint(pickResult)) {
        this.editFeature()
      }
    } else if (this.selection.mode === 'move') {
      this.moveFeature()
    } else if (this.selection.mode === 'add') {
      if (!this.selection.featureTemplate) throw new Error(`(onLeftClick) can't create feature without featureTemplate`)
      this.addFeature(this.selection.featureTemplate).catch((e) => app.showSnackbar(e.message, PanelType.Warning))
    }
  }

  onMove(_e: BABYLON.IMouseEvent, pickResult: BABYLON.PickingInfo | null) {
    if (!pickResult) {
      return
    }

    this.lastPick = pickResult

    if (!this.updateSelectorAndSpawnPoint(pickResult)) {
      return
    }

    if (this.selection.mode === 'add') {
      if (this.selection.look) return
      if (!this._prematureFeature && this.selection.featureTemplate) {
        this.addPrematureFeature(this.selection.featureTemplate)
      }
      if (this._prematureFeature) {
        this.spawnFeatureLoadingMesh?.position.copyFrom(this.selector.position)
        this.spawnFeatureLoadingMesh?.scaling.copyFrom(this.selector.scaling)
        this.spawnFeatureLoadingMesh?.rotation.copyFrom(this.selector.rotation)
        this._prematureFeature.update({
          position: this.spawnPoint.asArray() as [number, number, number],
          rotation: this.spawnRotation.asArray() as [number, number, number],
        })
      }
    }
  }

  inspectFeature() {
    const feature = this.selection.feature
    if (feature) {
      feature.inspect()
    }
  }

  async moveFeature() {
    if (!this.selection.feature) {
      console.warn('moveFeature(): called without a feature selected')
      return
    }
    let feature = this.selection.feature

    if (feature.group) {
      const parent = feature.group

      if (!feature.mostParent.mesh) {
        throw new Error('moveFeature: parent must have a mesh')
      }

      // get a transform node representing what the feature would be like if it didn't belong to any groups.
      const ungroupedTransform = getMeshReplicaTransform(feature.mostParent.mesh)

      // update this make-believe ungrouped version of the feature using the spawn information. This means that the transform node is now centered on the place where the user clicked
      ungroupedTransform.position = this.spawnPoint
      if (parent.mesh) {
        // for our ungrouped transform node positioned on at the place the user clicked, what would its transform vectors look like if the transform node was parented to the feature's group?
        const transformVectors = getTransformVectorsRelativeToNode(ungroupedTransform, parent.mesh)

        // update the feature
        feature.set({
          position: transformVectors.position.asArray() as [number, number, number],
          rotation: transformVectors.rotation.asArray() as [number, number, number],
        })
      }
      ungroupedTransform.dispose()
      return
    }
    const props = {
      position: this.spawnPoint.asArray() as [number, number, number],
      rotation: this.spawnRotation.asArray() as [number, number, number],
    }

    if (this.selection.parcel && feature.parcel !== this.selection.parcel) {
      // feature has moved to a different parcel
      // delete and then add to other parcel
      const description = { ...feature.description, ...(feature.type == 'group' ? templateFromFeature()(feature) : {}) }
      Object.assign(description, props)
      feature.delete()
      const newFeature = await this.addFeature(description as any, true)
      if (!newFeature) {
        console.warn("Couldn't create feature in new parcel")
        return
      }
      feature = newFeature
      return
    }

    feature.set(props)
  }

  unHighlight() {
    this.selector.visibility = 0
    this.selector.parent = null!
    // note: commenting this causes secondary selection to persist through open/close panel.
    // is that the UX we want?
    // this.setSecondarySelection([])
  }

  highlight() {
    this.selector.visibility = 1
  }

  updateHighlight(mesh?: BABYLON.AbstractMesh) {
    const feature = this.selection.feature
    if (feature && hasGizmos(feature)) {
      this.selector.visibility = 0
      return
    }
    const target = mesh ?? (feature?.mesh instanceof BABYLON.AbstractMesh ? feature.mesh : undefined)

    // flat wall features are thin rotated planes - world AABB floats off the screen.
    // match the mesh world pose; force a visible Z so scale.z=0 still outlines.
    if (feature && isFlatWallFeature(feature) && target) {
      const wm = target.computeWorldMatrix(true)
      wm.decompose(highlightScale, highlightRot, highlightPos)
      this.selector.parent = null!
      this.selector.position.copyFrom(highlightPos)
      if (!this.selector.rotationQuaternion) this.selector.rotationQuaternion = new BABYLON.Quaternion()
      this.selector.rotationQuaternion.copyFrom(highlightRot)
      this.selector.scaling.set(Math.abs(highlightScale.x) + OVERSIZE, Math.abs(highlightScale.y) + OVERSIZE, Math.max(Math.abs(highlightScale.z) + OVERSIZE, 0.05))
      this.highlight()
      return
    }

    this.selector.parent = null!
    this.selector.rotationQuaternion = null

    const boundingBox = target ? boundingBoxOfMesh(target) : feature?.boundingBox
    if (!boundingBox) return

    this.selector.position.copyFrom(boundingBox.centerWorld)

    this.selector.scaling
      .copyFrom(boundingBox.maximumWorld)
      .subtractInPlace(boundingBox.minimumWorld)
      .addInPlace(new BABYLON.Vector3(OVERSIZE, OVERSIZE, OVERSIZE))

    this.selector.rotation.set(0, 0, 0)
    this.highlight()
  }

  highlightFeature(feature: MeshedFeature, mesh?: BABYLON.AbstractMesh) {
    const parcel = feature.parcel
    Object.assign(this.selection, { parcel, feature })
    this.updateHighlight(feature.mesh instanceof BABYLON.AbstractMesh ? feature.mesh : undefined)
  }

  spawnPlaceholder(info: BABYLON.PickingInfo, featureTemplate: any) {
    this.deactivate()

    this.selection = {
      mode: 'add',
      featureTemplate,
    }

    if (!this.updateSelectorAndSpawnPoint(info)) {
      return
    }
  }

  spawn(info: BABYLON.PickingInfo, featureTemplate?: any): Promise<Feature> | null {
    // debugger

    this.selection = {
      mode: 'add',
      featureTemplate,
    }

    if (!this.updateSelectorAndSpawnPoint(info)) {
      return null
    }

    this.deactivate()

    Object.assign(this.selection, { featureTemplate })

    if (!this.selection.featureTemplate) throw new Error(`(spawn) can't create feature without featureTemplate`)
    return this.addFeature(this.selection.featureTemplate)
  }

  updateSelectorAndSpawnPoint(pickResult: BABYLON.PickingInfo): boolean {
    const pickedNormal = pickResult.getNormal()
    const pickedPoint = pickResult.pickedPoint
    if (!pickResult || !pickedPoint) {
      this.unHighlight()
      return false
    }

    const pickedPointRounded = roundVector3(pickedPoint.clone())

    // use the parcel of the picked feature
    const mesh = pickResult.pickedMesh as AbstractMeshExtended | null
    const pickedFeature: MeshedFeature | null = mesh && (mesh.feature ?? null)

    // inspector mode for figuring out who owns a particular feature and mod nerfing
    if (this.selection.mode === 'inspect' && pickedFeature && mesh && mesh.feature) {
      if (pickedNormal) {
        const rotation = getPlacementRotation(pickedNormal, pickedFeature, pickedPointRounded, cameraPosition(this.scene))
        this.selector.rotation = rotation
      }
      this.highlightFeature(mesh.feature, mesh!)
      return true
    }

    // if there are multiple parcels, we return the one that is closest to camera
    // this means that items will change ownership from parcels that are next to each other on
    // exterior walls depending on what parcel you are standing in when you move the feature
    const cameraPos = cameraPosition(this.scene)
    const boundingParcel = this.user.getParcels(pickedPointRounded).sort((a, b) => {
      return distanceToAABB(cameraPos, a.exteriorBounds) - distanceToAABB(cameraPos, b.exteriorBounds)
    })[0]

    // if we picked a feature, just use it's parcel so that we can still edit features outside of
    // their parent parcel

    const canEditOrNerf = pickedFeature?.parcel.canEdit || pickedFeature?.checkCanNerf()
    const parcel = canEditOrNerf ? pickedFeature?.parcel : boundingParcel

    if (!parcel) {
      this.unHighlight()
      return false
    }

    if (this.selection.mode === 'edit') {
      if (!mesh || !canEditOrNerf) {
        this.unHighlight()
        return false
      }

      let feature: MeshedFeature | null = null

      if (mesh['feature']) {
        feature = mesh['feature']
      } else if (mesh.parent && (mesh.parent as AbstractMeshExtended)['feature']) {
        feature = (mesh.parent as AbstractMeshExtended)['feature'] ?? null
      }

      if (!feature) {
        this.unHighlight()
        return false
      }

      this.highlightFeature(feature.mostParent)

      return true
    } else if (this.selection.mode === 'move') {
      const feature = this.selection.feature as MeshedFeature
      if (!feature || !pickedNormal) {
        this.unHighlight()
        return false
      }

      const boundingBox = this.selection.bounds ?? feature.boundingBox
      if (!boundingBox) return false

      const rotation = getPlacementRotation(pickedNormal, feature, pickedPointRounded, cameraPosition(this.scene))
      this.spawnRotation = rotation
      this.selector.rotation = rotation
      this.selector.parent = parcel!.transform!
      this.selection.parcel = boundingParcel

      const scale = feature.type === 'button' ? BABYLON.Vector3.One() : feature.scale
      const { spawnPoint, selectorCenter } = placementFromPick(pickedPointRounded, pickedNormal, rotation, boundingBox.minimum, boundingBox.maximum, scale, parcel.transform.position)

      const localSize = boundingBox.maximum.subtract(boundingBox.minimum)
      this.selector.scaling.set(localSize.x + OVERSIZE, localSize.y + OVERSIZE, Math.max(localSize.z + OVERSIZE, 0.05))
      this.selector.position.copyFrom(selectorCenter)
      this.spawnPoint = spawnPoint
      this.selector.visibility = 1

      return true
    } else if (this.selection.mode === 'add') {
      if (!pickedNormal || !this.selection.featureTemplate) {
        return false
      }
      this.selector.parent = parcel!.transform!

      const look = this.selection.look
      const bb = look ?? this.selection.bounds ?? this.selection.feature?.boundingBox ?? this._prematureFeature?.boundingBox ?? null
      const accurateScale = getAccurateScaleGivenBoundingBox(this.selection.featureTemplate, bb)
      const featureTemplateScale = this.selection.featureTemplate.scale
      const featureScale = () => (accurateScale ? accurateScale : featureTemplateScale)
      let rotation = getPlacementRotation(pickedNormal, this.selection.featureTemplate, pickedPointRounded, cameraPosition(this.scene))
      if (look) {
        const toward = cameraPos.subtract(pickedPointRounded)
        rotation = new BABYLON.Vector3(0, Math.round(Math.atan2(toward.x, toward.z) / HALF) * HALF, 0)
      } else if (this.selection.feature && pickedNormal.y > 0) {
        rotation = rotation.clone()
        rotation.y = this.selection.feature.rotation.y
      }

      const scale = featureScale()
      const scaleVec = new BABYLON.Vector3(scale[0], scale[1], scale[2])
      const bounds = bb ? { min: bb.minimum, max: bb.maximum } : localBoundsForTemplate(this.selection.featureTemplate.type, scale)
      const { spawnPoint, selectorCenter } = placementFromPick(pickedPointRounded, pickedNormal, rotation, bounds.min, bounds.max, scaleVec, parcel.transform.position)

      if (look) {
        const world = BABYLON.Matrix.RotationY(rotation.y).setTranslation(spawnPoint.add(parcel.transform.position))
        if (!parcel.canEdit || pickedNormal.y < 0.99 || look.vectors.some((v) => !parcel.contains(BABYLON.Vector3.TransformCoordinates(v, world)))) {
          this.unHighlight()
          return false
        }
      }
      this.selector.rotation = rotation
      const localSize = bounds.max.subtract(bounds.min)
      // zero-depth 2D templates (showbox scale.z=0) still need a visible ghost outline
      this.selector.scaling.set(localSize.x + OVERSIZE, localSize.y + OVERSIZE, Math.max(localSize.z + OVERSIZE, 0.05))
      this.selector.position.copyFrom(selectorCenter)
      this.spawnPoint = spawnPoint
      this.spawnRotation = rotation

      this.selector.visibility = 1

      Object.assign(this.selection, { parcel })

      return true
    }
    return false
  }
}

const roundVector3 = (vector: BABYLON.Vector3): BABYLON.Vector3 => {
  const roundingFunction = (value: any) => Math.round(value * 4) / 4
  vector.x = roundingFunction(vector.x)
  vector.y = roundingFunction(vector.y)
  vector.z = roundingFunction(vector.z)

  return vector
}

const isVoxelFieldMesh = (mesh: BABYLON.AbstractMesh) => mesh.isVisible && mesh.isPickable && (mesh.name.startsWith('voxel-field/opaque') || mesh.name.startsWith('voxelizer/'))

// to check if the normal belongs to a wall
export const normalIsFromWall = (normal: BABYLON.Vector3): 'z' | 'x' | false => {
  return !!Math.abs(normal.z) ? 'z' : !!Math.abs(normal.x) ? 'x' : false
}

const HALF = Math.PI / 2

// 2D screens on floor/ceiling: stand upright, yaw toward the camera (snapped to 90deg)
const getPseudoBillboardRotation = (pickedPoint: BABYLON.Vector3, camPos: BABYLON.Vector3): BABYLON.Vector3 => {
  const a = new BABYLON.Vector2(pickedPoint.x, pickedPoint.z)
  const b = new BABYLON.Vector2(camPos.x, camPos.z)
  let yaw = Math.PI * 0.5 - BABYLON.Angle.BetweenTwoPoints(b, a).radians()
  const granularity = Math.PI / 2
  yaw = Math.round(yaw / granularity) * granularity
  return new BABYLON.Vector3(0, yaw, 0)
}

const getPlacementRotation = (normal: BABYLON.Vector3, feature: MeshedFeature | FeatureTemplate, pickPoint: BABYLON.Vector3, camPos: BABYLON.Vector3): BABYLON.Vector3 => {
  // Buttons face up in model space. Keep the label upright on every wall.
  if (feature.type === 'button') {
    if (normal.y < 0) return new BABYLON.Vector3(Math.PI, 0, 0)
    if (normal.y > 0) return getPseudoBillboardRotation(pickPoint, camPos)
    return new BABYLON.Vector3(-HALF, Math.atan2(-normal.x, -normal.z), 0)
  }
  const is3D = feature instanceof MeshedFeature ? !(feature instanceof Feature2D) : getAxes(feature.type).length === 1
  if (Math.abs(normal.y) > 0) {
    if (is3D) {
      return normal.y > 0 ? new BABYLON.Vector3(0, 0, 0) : new BABYLON.Vector3(0, 0, Math.PI)
    }
    // showbox/image/video etc - never lay flat on the floor (invisible zero-depth plane)
    return getPseudoBillboardRotation(pickPoint, camPos)
  }
  if (Math.abs(normal.x) > 0) {
    if (is3D) {
      return new BABYLON.Vector3(0, 0, normal.x > 0 ? -HALF : HALF)
    }
    return new BABYLON.Vector3(0, normal.x > 0 ? -HALF : HALF, 0)
  }
  if (is3D) {
    return new BABYLON.Vector3(normal.z > 0 ? HALF : -HALF, 0, 0)
  }
  return new BABYLON.Vector3(0, normal.z > 0 ? Math.PI : 0, 0)
}

// Group.boundingBox is in world space. Placement needs the corners relative to the group pivot.
function placementBounds(feature?: Feature) {
  if (feature?.type === 'button' && feature.mesh) {
    // VOX bounds are in raw voxel units. Apply the import pivot and size once, before rotating onto the wall.
    const box = feature.boundingBox!
    const pivot = feature.mesh.getPivotMatrix()
    const scale = feature.scale
    const local = (p: BABYLON.Vector3) => BABYLON.Vector3.TransformCoordinates(p, pivot).multiplyInPlace(scale)
    return new BABYLON.BoundingBox(local(box.minimum), local(box.maximum))
  }
  if (!(feature instanceof Group) || !feature.mesh) return
  const inverse = BABYLON.Matrix.Invert(feature.mesh.computeWorldMatrix(true))
  const min = new BABYLON.Vector3(Infinity, Infinity, Infinity)
  const max = min.negate()
  const point = new BABYLON.Vector3()
  for (const mesh of feature.mesh.getChildMeshes()) {
    mesh.computeWorldMatrix(true)
    for (const corner of mesh.getBoundingInfo().boundingBox.vectorsWorld) {
      BABYLON.Vector3.TransformCoordinatesToRef(corner, inverse, point)
      min.minimizeInPlace(point)
      max.maximizeInPlace(point)
    }
  }
  if (min.x <= max.x) return new BABYLON.BoundingBox(min, max)
}

const localBoundsForTemplate = (type: FeatureTemplate['type'], scale: number[]) => {
  const [sx, sy, sz] = scale
  const is3D = getAxes(type).length === 1
  if (is3D) {
    return {
      min: new BABYLON.Vector3(-sx / 2, 0, -sz / 2),
      max: new BABYLON.Vector3(sx / 2, sy, sz / 2),
    }
  }
  return {
    min: new BABYLON.Vector3(-sx / 2, -sy / 2, 0),
    max: new BABYLON.Vector3(sx / 2, sy / 2, 0),
  }
}

const placementFromPick = (
  pickPointWorld: BABYLON.Vector3,
  surfaceNormal: BABYLON.Vector3,
  rotation: BABYLON.Vector3,
  localMin: BABYLON.Vector3,
  localMax: BABYLON.Vector3,
  scale: BABYLON.Vector3,
  parcelPos: BABYLON.Vector3,
): { spawnPoint: BABYLON.Vector3; selectorCenter: BABYLON.Vector3 } => {
  const rotMat = BABYLON.Matrix.RotationYawPitchRoll(rotation.y, rotation.x, rotation.z)
  const scaleMat = BABYLON.Matrix.Scaling(scale.x, scale.y, scale.z)
  const mat = rotMat.multiply(scaleMat)
  const mid = (a: number, b: number) => (a + b) / 2

  const faces = [
    { center: new BABYLON.Vector3(mid(localMin.x, localMax.x), localMin.y, mid(localMin.z, localMax.z)), outward: new BABYLON.Vector3(0, -1, 0) },
    { center: new BABYLON.Vector3(mid(localMin.x, localMax.x), localMax.y, mid(localMin.z, localMax.z)), outward: new BABYLON.Vector3(0, 1, 0) },
    { center: new BABYLON.Vector3(localMin.x, mid(localMin.y, localMax.y), mid(localMin.z, localMax.z)), outward: new BABYLON.Vector3(-1, 0, 0) },
    { center: new BABYLON.Vector3(localMax.x, mid(localMin.y, localMax.y), mid(localMin.z, localMax.z)), outward: new BABYLON.Vector3(1, 0, 0) },
    { center: new BABYLON.Vector3(mid(localMin.x, localMax.x), mid(localMin.y, localMax.y), localMin.z), outward: new BABYLON.Vector3(0, 0, -1) },
    { center: new BABYLON.Vector3(mid(localMin.x, localMax.x), mid(localMin.y, localMax.y), localMax.z), outward: new BABYLON.Vector3(0, 0, 1) },
  ]

  const inward = surfaceNormal.scale(-1)
  let bestDot = -Infinity
  let contactLocal = faces[0].center
  for (const face of faces) {
    const outwardWorld = BABYLON.Vector3.TransformNormal(face.outward, rotMat).normalize()
    const dot = BABYLON.Vector3.Dot(outwardWorld, inward)
    if (dot > bestDot) {
      bestDot = dot
      contactLocal = face.center
    }
  }

  const contactOffset = BABYLON.Vector3.TransformCoordinates(contactLocal, mat)
  const bboxCenterLocal = localMin.add(localMax).scale(0.5)
  const centerOffset = BABYLON.Vector3.TransformCoordinates(bboxCenterLocal, mat)
  const pivotWorld = pickPointWorld.subtract(contactOffset)

  return {
    spawnPoint: pivotWorld.subtract(parcelPos),
    selectorCenter: pivotWorld.add(centerOffset).subtract(parcelPos),
  }
}
//Returns null or an array of the actual scale of the feature
const getAccurateScaleGivenBoundingBox = (featureTemplate: FeatureTemplate, BB: BABYLON.BoundingBox | null) => {
  if (!BB) {
    return null
  }
  if (featureTemplate.type === 'button') return [1, 1, 1]
  const scale = featureTemplate.scale
  const width = BB.maximum.x - BB.minimum.x
  const height = BB.maximum.y - BB.minimum.y
  const depth = BB.maximum.z - BB.minimum.z

  return featureTemplate.type == 'group' ? scale : [width * scale[0], height * scale[1], depth * scale[2]]
}

type TemplateOptions = {
  preservePosition: boolean
  preserveGroupId: boolean
}

const defaultTemplateOptions = {
  preservePosition: false,
  preserveGroupId: true,
}

export const templateFromFeature =
  (options: TemplateOptions = defaultTemplateOptions) =>
  (feature: MeshedFeature): FeatureTemplate => {
    const description = { ...feature.description }
    const scale = feature.tidyScale

    // clear out stuff that doesn't belong in a template
    delete description.uuid
    delete description.version

    if (!options.preserveGroupId) {
      // dedicated to group duplication
      delete description.groupId
    }

    const template = {
      ...description,
      scale,
    } as FeatureTemplate

    if (!options.preservePosition) delete template.position

    if (feature instanceof Group) {
      // children preserve their position
      const options = {
        preservePosition: true,
        preserveGroupId: false,
      }
      template.children = feature.children.map(templateFromFeature(options))
    }

    return template
  }
