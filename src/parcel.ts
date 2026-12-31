import { ethers } from 'ethers'
import { cameraPosition } from './utils/camera'
import { debounce, throttle } from 'lodash'
import type { NdArray } from 'ndarray'
import ndarray from 'ndarray'
import { v7 as uuid } from 'uuid'
import { defaultColors } from '../common/content/blocks'
import { recordParcelEvent } from '../common/helpers/apis'
import { isBatterySaver, isMobile } from '../common/helpers/detector'
import { ParcelUser } from '../common/helpers/parcel-helper'
import type { ApiParcelMessage } from '../common/messages/api-parcels'
import { FeatureRecord } from '../common/messages/feature'
import type { ParcelGeometry, ParcelKind, ParcelPatch, ParcelRecord, ParcelRef, ParcelSettings } from '../common/messages/parcel'
import { getBufferFromVoxels, getFieldShape, getVoxelsFromBuffer } from '../common/voxels/helpers'
import { VoxelSize } from '../common/voxels/mesher'
import { applyCleanPalette, buildCleanMesh } from './clean-mesher'
import { createWhiteTexture } from './textures/textures'
import { tilesetRuntimeUrl } from '../common/helpers/parcel-compile'
import type { LanternRecord } from '../common/messages/feature'
import { app } from '../web/src/state'
import { mintParcel } from '../web/src/helpers/mint-parcel'
import Autobuilder from './autobuild'
import { createFeature } from './features/create'
import Feature from './features/feature'
import type Grid from './grid'
import { isShared } from './materials'
import ParcelBudget from './parcel-budget'
import LuaBehaviours from './lua/behaviours'
import { featureOrder, instanceKey } from './utils'
import type { StreamStep } from './world-stream'
import { createEvent, TypedEventTarget } from './utils/EventEmitter'
import { tidyVec3 } from './utils/helpers'
import { ParcelEventMap } from './utils/parcel-event-map'
import { Action } from '../common/messages'
import { addVoxels, removeCollider } from './physics/world'
import { voxelCollider } from './monoworker/physics'

const isTest = process.env.NODE_ENV === 'test'

const NEARBY = isTest ? 92 : 64

const SPRITE_SLICE_DURATION = 0.5

export default class Parcel extends TypedEventTarget<ParcelEventMap> {
  private static defaultSoundSprite: BABYLON.Sound
  readonly id: number | string
  state: Record<string, Partial<FeatureRecord>> = {}
  name? = ''
  owner = ''
  parcel_users: Array<ParcelUser> | null
  suburb = 'Unknown suburb'
  island = 'Unknown island'
  readonly summary: ParcelRecord & { id?: number | string }
  readonly geometry: ParcelGeometry | undefined
  description: string | undefined
  readonly address: string
  readonly kind: ParcelKind | undefined
  tileset: string | undefined
  palette: string[] | undefined
  brightness: number | undefined
  settings: ParcelSettings
  voxels: string | undefined
  features: FeatureRecord[]
  featuresList: Feature[] = []
  parkedRides = 0
  field: NdArray<Uint16Array> | undefined
  voxelMesh: BABYLON.Mesh | undefined
  glassMesh: BABYLON.Mesh | undefined
  content: Partial<ParcelRecord> = {}
  readonly parentNode: BABYLON.TransformNode
  readonly budget: ParcelBudget
  socketAuth: string | undefined
  label: string | undefined
  featuresActive?: boolean // Are features active for this parcel? IE are we displaying features? May be in generation.
  readonly scene: BABYLON.Scene
  readonly transform: BABYLON.TransformNode & { parcel?: Parcel }
  readonly x1: number
  readonly y1: number
  readonly z1: number
  readonly x2: number
  readonly y2: number
  readonly z2: number
  /** Horizontal footprint in cm^2; used when picking smallest nested parcel. */
  get footprintCm2() {
    return Math.abs((this.x2 - this.x1) * (this.z2 - this.z1))
  }
  hash: string | undefined
  behaviours: LuaBehaviours | null = null
  loaded = false
  loading = false
  readonly featureBounds: BABYLON.BoundingBox
  readonly hardFeatureBounds: BABYLON.BoundingBox // Bounding box beyond the parcel bounds. Max distance from parcel bounds that a feature can be moved to.
  readonly exteriorBounds: BABYLON.BoundingBox
  public readonly grid: Grid
  private colliderVoxels: Int32Array | null = null
  floorReady = false
  private featureEpoch = 0
  private fieldUpdateTimeout: NodeJS.Timeout | null = null
  private voxelFieldGen = 0
  private readonly refreshVoxels: () => void
  readonly relight: () => void
  private readonly soundSprite: BABYLON.Sound | null = null
  /** Server-side preview: skip lua + bouncer after features load. */
  preview = false
  private entered = false
  autobuilt = false
  private _featureRoot: BABYLON.TransformNode | null = null

  get featureRoot(): BABYLON.TransformNode {
    if (this._featureRoot && !this._featureRoot.isDisposed()) return this._featureRoot
    this._featureRoot = new BABYLON.TransformNode(`features/${this.id}`, this.scene)
    this._featureRoot.parent = this.transform
    return this._featureRoot
  }

  tilesetTexture: BABYLON.Texture | null = null

  constructor(
    scene: BABYLON.Scene,
    parent: BABYLON.Nullable<BABYLON.TransformNode>,
    record: ParcelRecord & {
      id?: number | string
    },
    grid: Grid,
    precomputedField?: NdArray<Uint16Array>,
  ) {
    super()
    this.scene = scene
    if (parent?.parent) {
      throw new Error('parcel: Constructing with a non-root parent node unsupported - coordinate translation assumptions will break')
    }
    this.parentNode = parent ?? new BABYLON.TransformNode(`parcel/${record.id}/root`, scene)
    this.grid = grid

    this.id = record.id
    this.address = record.address || 'Unknown address'
    this.x1 = record.x1
    this.x2 = record.x2
    this.y1 = record.y1
    this.y2 = record.y2
    this.z1 = record.z1
    this.z2 = record.z2
    this.kind = record.kind
    this.tileset = record.tileset || undefined
    this.palette = record.palette || undefined
    this.brightness = record.brightness || 1
    this.features = record.features || []
    this.parcel_users = record.parcel_users || []
    this.voxels = record.voxels
    this.geometry = record.geometry
    this.settings = record.settings || {}

    this.summary = record
    this.autobuild()

    this.updateMeta(record)

    if (!Parcel.defaultSoundSprite && Parcel.audio) {
      try {
        Parcel.defaultSoundSprite = new BABYLON.Sound('parcel-sound-sprite', `/sounds/default-parcel-sprite.wav`, this.scene, null, {
          distanceModel: 'exponential',
          spatialSound: true,
          maxDistance: 32,
          rolloffFactor: 1.2,
          refDistance: 3,
        })
        Parcel.audio.addToParcelBus(Parcel.defaultSoundSprite)
      } catch (e) {
        // fails in perf-test
      }
    }

    if (!this.soundSprite) {
      this.soundSprite = Parcel.defaultSoundSprite
    }

    this.content = record

    this.refreshVoxels = throttle(() => this.generate(), 10, { leading: false, trailing: true })
    this.relight = debounce(() => this.generate(), 150)

    this.transform = new BABYLON.TransformNode(`parcel/${this.id}`, scene)
    this.transform.metadata = { isParcel: true }
    this.transform.position.copyFrom(this.boundingBox.center)
    this.transform.position.y = this.min.y

    this.transform.parent = null

    // Used to work out which parcel meshes belong to (in feature tool editor)
    this.transform['parcel'] = this

    this.budget = new ParcelBudget(this)

    const streetWidth = 4
    const overHeight = 8
    const underHeight = 1
    // this.sandbox is set via `updateMeta()` above
    this.featureBounds = this.sandbox
      ? this.boundingBox
      : new BABYLON.BoundingBox(
          new BABYLON.Vector3(this.x1 - streetWidth, this.y1 - underHeight, this.z1 - streetWidth),
          new BABYLON.Vector3(this.x2 + streetWidth, this.y2 + overHeight, this.z2 + streetWidth),
          this.parentNode.getWorldMatrix(),
        )

    const hardFeatureBound = 25

    // in sandbox, set hardBoundingbox to be the featureBounds
    this.hardFeatureBounds = this.sandbox
      ? new BABYLON.BoundingBox(
          new BABYLON.Vector3(this.x1 - streetWidth, this.y1 - underHeight, this.z1 - streetWidth),
          new BABYLON.Vector3(this.x2 + streetWidth, this.y2 + overHeight, this.z2 + streetWidth),
          this.parentNode.getWorldMatrix(),
        )
      : new BABYLON.BoundingBox(
          new BABYLON.Vector3(this.x1 - hardFeatureBound, this.y1 - hardFeatureBound, this.z1 - hardFeatureBound),
          new BABYLON.Vector3(this.x2 + hardFeatureBound, this.y2 + hardFeatureBound, this.z2 + hardFeatureBound),
          this.parentNode.getWorldMatrix(),
        )

    // fix parcel offset, but leave enough for exterior signage
    const grace = 0.1
    const offset = 0.25

    // this.sandbox is set via `updateMeta()` above
    this.exteriorBounds = this.sandbox
      ? this.boundingBox
      : new BABYLON.BoundingBox(
          new BABYLON.Vector3(this.x1 + offset - grace, this.y1 + offset - grace, this.z1 + offset - grace),
          new BABYLON.Vector3(this.x2 + offset + grace, this.y2 + offset + grace, this.z2 + offset + grace),
          this.parentNode.getWorldMatrix(),
        )

    // Use pre-computed field if provided (from grid-worker)
    if (precomputedField) {
      // If precomputedField came from worker, it might be a plain object - reconstruct as ndarray
      const fieldData = precomputedField as any
      if (fieldData.data && fieldData.shape && fieldData.stride) {
        this.field = ndarray(fieldData.data, fieldData.shape, fieldData.stride, fieldData.offset)
      } else {
        // Already a proper ndarray
        this.field = precomputedField
      }
    }
  }

  get needsMint() {
    return typeof this.id === 'number' && this.id >= 9100
  }

  async requestMint() {
    if (typeof this.id !== 'number') return
    try {
      await mintParcel(this as any)
    } catch (err) {
      console.error('On-chain minting failed:', err)
    }
  }

  get disableField() {
    return !this.grid.hasField
  }

  private autobuild() {
    if (this.disableField) {
      return
    }

    if (this.voxels && this.voxels.length > 0) {
      return
    }

    const builder = new Autobuilder(this)
    builder.build()

    if (!this.voxels) {
      this.voxels = builder.getVoxels()
    }

    if (!this.features.length) {
      this.features = builder.getFeatures()
    }

    this.autobuilt = true
  }

  private static get audio() {
    return window._audio
  }

  get parcelUsers() {
    return this.parcel_users
  }

  /**
   * Returns all wallets set as "contributor"
   */
  public get contributors() {
    return this.parcel_users?.filter((pu) => pu.role == 'contributor').map((pu) => pu.owner) || []
  }

  // The parcel page info URL
  public get url() {
    if (typeof this.id !== 'number') return `/spaces/${this.id}/play`
    return `/parcels/${this.id}`
  }

  /**
   * Returns all wallets set as parcel owner
   */
  get owners() {
    return [this.owner, ...(this.parcel_users?.filter((pu) => pu.role == 'owner').map((pu) => pu.owner) || [])]
  }

  private get isBuilder() {
    const wallet = window.user?.wallet?.toLowerCase()
    return !!wallet && [...this.contributors, ...this.owners].some((w) => w?.toLowerCase().trim() === wallet)
  }

  get canEdit(): boolean {
    if (app.isAdmin() || this.sandbox || this.isBuilder) return true

    // override canEdit if the role has been assigned by the grid socket
    if (this.socketAuth !== undefined) {
      if (this.socketAuth == 'Temporarily Banned') {
        return false
      }
      return !!this.socketAuth && this.socketAuth !== 'Moderator'
    }

    return false
  }

  get isNearby() {
    return this.toCamera().lengthSquared() < NEARBY * NEARBY
  }

  get paletteColors(): BABYLON.Color3[] {
    if (!this.palette) {
      return defaultColors.map(BABYLON.Color3.FromHexString)
    }
    return this.palette.map((c, i) => c || defaultColors[i]).map(BABYLON.Color3.FromHexString)
  }

  get sandbox() {
    return !!this.summary.sandbox
  }

  get hostedScripts() {
    return !!this.settings.hosted_scripts
  }

  get fieldShape(): [number, number, number] {
    return getFieldShape(this)
  }

  private _boundingBox: BABYLON.BoundingBox | null = null

  /**
   * Get the parcel's bounding box: min/max in grid coordinates, minimumWorld/maximumWorld in absolute
   */
  get boundingBox(): BABYLON.BoundingBox {
    if (!this._boundingBox) {
      this._boundingBox = new BABYLON.BoundingBox(this.min, this.max, this.parentNode.getWorldMatrix())
    }
    return this._boundingBox
  }

  // the standalone bounding boxes cache their world vectors from the parent matrix at construction.
  syncWorldBounds() {}

  get width() {
    return (this.x2 - this.x1) / VoxelSize
  }

  get height() {
    return (this.y2 - this.y1) / VoxelSize
  }

  get depth() {
    return (this.z2 - this.z1) / VoxelSize
  }

  /**
   * Necessary to avoid z-fighting of inner and outer parcels
   * This is the smallest value to avoid the z-fighting, smaller than that and z-fighting is back
   */
  private get ZFightingNudge() {
    return this.kind == 'inner' ? 0.0025 : 0 // magic value
  }

  /**
   * Minimum parcel bound, in grid coordinates
   */
  private get min(): BABYLON.Vector3 {
    return new BABYLON.Vector3(this.x1, this.y1, this.z1)
  }

  /**
   * Minimum parcel bound, in grid coordinates
   */
  private get max(): BABYLON.Vector3 {
    return new BABYLON.Vector3(this.x2, this.y2, this.z2)
  }

  performanceScores() {
    let indicesCount = 0
    indicesCount += this.voxelMesh?.getTotalIndices() || 0
    indicesCount += this.glassMesh?.getTotalIndices() || 0
    let animated = 0
    let groups = 0

    this.featuresList.forEach((f) => {
      if (f.isAnimated) animated++
      if (f.type === 'group') groups++
      if (f.mesh instanceof BABYLON.AbstractMesh && !f.mesh.isAnInstance) {
        indicesCount += f.mesh?.getTotalIndices() || 0
      }
    })

    return {
      triangles: indicesCount / 3,
      animated: animated,
      groups: groups,
      features: {
        active: this.featuresList.length,
        total: this.features.length,
      },
    }
  }

  pointWithinHardFeatureBounds(point: BABYLON.Vector3): boolean {
    return this.hardFeatureBounds.intersectsPoint(point)
  }

  /**
   * Get the voxel value for the given parcel-relative point.
   * Returns null if the point doesn't point to a voxel in this parcel.
   * Returns 0 if the voxel is empty.
   */
  voxelValueFromPositionInParcel(pos: BABYLON.Vector3): number | null {
    const coord = this.voxelCoordFromPositionInParcel(pos)
    if (coord) {
      return this.field?.get(coord[0], coord[1], coord[2]) ?? null
    }
    return null
  }

  get localOnly() {
    if (!this.sandbox) return false
    if (!this.socketAuth) return !this.isBuilder
    return this.socketAuth !== 'Owner' && this.socketAuth !== 'Collaborator'
  }

  sendPatch(patch: ParcelPatch) {
    if (this.localOnly || typeof this.id !== 'number') return
    this.grid.patchParcel(this.id, patch)
  }

  sendStatePatch(patch: Record<string, any>) {
    if (this.sandbox || typeof this.id !== 'number') return
    this.receiveStatePatch(patch)
    this.grid.patchParcelState(this.id, patch)
  }

  private async summarize() {
    if (this.field) {
      const voxels = getVoxelsFromBuffer(this.field.data.buffer)
      Object.assign(this.summary, { voxels })
    }

    const features = this.featuresList.map((f) => f.description)
    Object.assign(this.summary, { features })
  }

  get textureSize(): 1024 | undefined {
    // James_Alec_Hardy's galleries use 1024px artwork.
    return this.owner.toLowerCase() === '0x27641a64101ff152539dc88c24e09ff36dc671c0' ? 1024 : undefined
  }

  updateMeta(meta: ParcelRef) {
    this.name = meta.name || undefined
    this.description = meta.description || undefined
    this.suburb = meta.suburb || 'Unknown suburb'
    this.hash = meta.hash || undefined
    this.island = meta.island || 'Unknown island'
    this.owner = meta.owner && typeof meta.owner === 'object' ? (meta.owner as any).owner : (meta.owner ?? '')
    this.parcel_users = meta.parcel_users || []
    this.settings = meta.settings || {}
    ;(this.summary as any).sandbox = !!(meta as any).sandbox
  }

  /**
   * Checks if both this parcel and the bottom parcel (if any) are editable
   * @returns true if both parcels are editable
   */
  isMergeableUnit = () => {
    if ((this.kind && this.kind !== 'unit') || this.y1 <= 0) return false
    const parcelCenter = this.exteriorBounds.center

    const height = this.exteriorBounds.maximum.y - this.exteriorBounds.minimum.y
    // find parcel that contains point 2m under this parcel
    const pointUnderTheParcel = parcelCenter.clone().subtractFromFloats(0, height / 2 + 2, 0)
    // Because getParcels returns multiple parcels we want to make sure the parcel is different to the current one
    const bottomParcel = window.user.getParcels(pointUnderTheParcel).filter((p) => p.id != this.id)[0]
    return this.canEdit && !!bottomParcel?.canEdit
  }

  receivePatch(patch: ParcelPatch) {
    if (patch.features) {
      let showboxRemoved = false
      for (const uuid in patch.features) {
        if (!Object.prototype.hasOwnProperty.call(patch.features, uuid)) continue

        const value = patch.features[uuid]

        const feature = this.getFeatureByUuid(uuid)
        if (!value) {
          // DELETE
          const fi = this.features.findIndex((f) => f?.uuid === uuid)
          if (fi > -1) this.features.splice(fi, 1)
          if (feature) {
            if (feature.type === 'showbox') showboxRemoved = true
            const i = this.featuresList.indexOf(feature)
            if (i > -1) {
              this.featuresList.splice(i, 1)
            }
            feature.dispose()
          }
        } else if (feature) {
          // UPDATE
          feature.update(value)
        } else {
          // ADD
          // todo: if feature value is only partial then the create might fail
          this.createFeature(value as FeatureRecord).then()
        }
      }
      // deleting a showbox can promote the next one to primary - refresh all showboxes
      if (showboxRemoved) {
        this.featuresList.forEach((f) => {
          if (f?.type === 'showbox') (f as any).reconcileActiveStream?.()
        })
      }
    }
    if (patch.voxels) {
      if (typeof patch.voxels === 'string') {
        this.voxels = patch.voxels
      } else {
        this.setField(patch.voxels.positions, patch.voxels.value)
        this.voxels = this.field ? getVoxelsFromBuffer(this.field.data.buffer) : undefined
      }

      this.refreshVoxels()
    }

    if (patch.palette) {
      this.palette = patch.palette
      this.refreshPalette()
    }
    if (patch.tileset !== undefined) this.applyTileset(patch.tileset)
  }

  receiveStatePatch(patch: Record<string, Partial<FeatureRecord>>) {
    const showboxLiveMoved = '__showbox_live' in patch
    if (showboxLiveMoved) {
      const live = (patch as Record<string, any>).__showbox_live
      if (live == null) delete (this.state as any).__showbox_live
      else (this.state as any).__showbox_live = live
    }
    Object.entries(patch).forEach(([uuid, value]) => {
      if (uuid === '__showbox_live') return
      const feature = this.getFeatureByUuid(uuid)

      // cache the value in case the feature hasn't loaded yet
      this.state[uuid] = value
      if (feature) {
        feature.receiveState(value)
      }
    })
    if (showboxLiveMoved) {
      this.featuresList.forEach((f) => {
        if (f?.type === 'showbox') (f as any).reconcileActiveStream?.()
      })
    }
  }

  getFeatureByUuid(uuid: string) {
    return this.featuresList.find((f) => f && f.uuid === uuid)
  }

  getFeaturesByType(type: string) {
    return this.featuresList.filter((f) => f && f.type === type)
  }

  // First non-angle showbox in parcel content order (not featuresList load order).
  // Skip uuids that were deleted locally but not yet dropped from this.features.
  primaryShowboxUuid(): string | null {
    for (const f of this.features) {
      if (!f || f.type !== 'showbox' || !f.uuid || f.angleMode) continue
      if (this.getFeatureByUuid(f.uuid)) return f.uuid
    }
    for (const f of this.features) {
      if (f?.type === 'showbox' && f.uuid && this.getFeatureByUuid(f.uuid)) return f.uuid
    }
    for (const f of this.featuresList) {
      if (f?.type !== 'showbox' || (f as any).description?.angleMode) continue
      return f.uuid
    }
    for (const f of this.featuresList) {
      if (f?.type === 'showbox') return f.uuid
    }
    return null
  }

  primaryShowbox(): Feature | undefined {
    const id = this.primaryShowboxUuid()
    return id ? this.getFeatureByUuid(id) : undefined
  }

  update(record: Record<string, any>) {
    // legacy
    delete record.contributors
    Object.assign(this, record)

    this.regenerate()
  }

  toCamera(): BABYLON.Vector3 {
    if (this.scene.activeCamera && 'target' in this.scene.activeCamera) {
      return this.transform.position.subtract(this.scene.activeCamera['target'] as BABYLON.Vector3)
    }
    if (this.scene.activeCamera) {
      return this.transform.position.subtract(cameraPosition(this.scene))
    }
    return new BABYLON.Vector3(0, 0, 0)
  }

  onTileSetUpdate: BABYLON.Observable<void> = new BABYLON.Observable<void>()

  setPalette(colors: Array<string> | undefined) {
    this.applyPaletteLive(colors)
    this.sendPalette()
    this.onTileSetUpdate.notifyObservers()
  }

  // instant local tint update (no network) - used while dragging the color wheel
  applyPaletteLive(colors: Array<string> | undefined) {
    this.palette = colors
    Object.assign(this.content, { palette: colors })
    this.refreshPalette()
  }

  setTileset(tileset: string | false) {
    this.applyTileset(tileset)
    this.sendPatch({ tileset })
  }

  private applyTileset(tileset: string | false) {
    this.tilesetTexture?.dispose()
    this.tilesetTexture = null
    this.tileset = tileset || undefined
    this.content.tileset = tileset
    this.refreshVoxels()
    this.onTileSetUpdate.notifyObservers()
  }

  resetTileSet() {
    this.tilesetTexture?.dispose()
    this.tilesetTexture = null

    if (!this.voxelMesh) {
      console.warn('parcel.resetTileSet: Parcel not meshed')
      return
    }

    this.refreshVoxels()
  }

  loadField() {
    this.field = getBufferFromVoxels(this)
  }

  async generate() {
    this.loaded = true

    if (!this.voxels) {
      return
    }

    if (!this.field) {
      this.loadField()
    }

    try {
      await this.generateVoxelField()
    } catch (error: any) {
      if (error?.name === 'AbortError') return
      console.error(`Error generating voxel field for parcel ${this.id}`, error)
      this.loaded = false
    }
  }

  async createFeature(description: FeatureRecord, rootFeature?: Feature): Promise<Feature> {
    if (!this.featuresActive) {
      throw new Error('createFeature: parcel is not active')
    }

    if (!description) {
      throw new Error('createFeature: feature description is required')
    }

    if (!this.loaded) {
      throw new Error('createFeature: parcel is not loaded')
    }

    if (!this.budget.consume(description)) {
      throw new Error(`feature type ${description.type} is over budget`)
    }

    const epoch = this.featureEpoch
    const feature = createFeature(this.scene, this, description.uuid || uuid(), description)
    this.featuresList.push(feature)

    try {
      if (rootFeature) await feature.generateInstance(rootFeature)
      else await feature.generate()
      await (feature as any).loading
    } catch (error) {
      this.destroyFeature(feature)
      throw error
    }
    if (epoch !== this.featureEpoch || feature.disposed) {
      this.destroyFeature(feature)
      return feature
    }

    // forward the state once feature has loaded
    if (feature.uuid in this.state) {
      feature.receiveState(this.state[feature.uuid])
    }

    this.onFeatureCreated(feature)

    return feature
  }

  destroyFeature(f: Feature) {
    const i = this.featuresList.indexOf(f)

    if (i >= 0) {
      this.budget.unconsume(f)
      this.featuresList.splice(i, 1)
    }

    f.dispose()
  }

  // rootFeature is used for instancing

  onEnter() {
    this.entered = true

    // Enter
    window.connector.sendMetric(Action.Enter, this.id)

    // Record event to surveyor.crvox.com
    recordParcelEvent({
      parcel_id: typeof this.id == 'string' ? this.id : this.id.toString(),
      avatar: { uuid: window.connector.persona.uuid, wallet: window.user.wallet },
      feature: null,
      metadata: null,
      event_type: 'playerenter',
    })

    if (this.featuresList) {
      this.featuresList.forEach((f) => {
        if (f.onEnter) {
          f.onEnter()
        }
      })
    }
  }

  onExit() {
    this.entered = false

    // Exit
    window.connector.sendMetric(Action.Exit, this.id)

    // Record event to surveyor.crvox.com
    recordParcelEvent({
      parcel_id: typeof this.id == 'string' ? this.id : this.id.toString(),
      avatar: { uuid: window.connector.persona.uuid, wallet: window.connector.persona.avatar?.wallet },
      feature: null,
      metadata: null,
      event_type: 'playerleave',
    })

    if (!this.featuresList) {
      return
    }

    this.featuresList.forEach((f) => {
      if (f.onExit) {
        f.onExit()
      }
    })
  }

  unload() {
    this.stop()
    this.loaded = false
    this.loading = false

    if (this.voxelMesh) this.dispatchEvent(createEvent('MeshUnloading', this.voxelMesh))
    if (this.glassMesh) this.dispatchEvent(createEvent('MeshUnloading', this.glassMesh))

    this.unregisterPhysics()
    this.tilesetTexture?.dispose()
    this.tilesetTexture = null

    this.featuresList.forEach((feature) => {
      feature.dispose()
    })
    this._featureRoot = null
    this.transform.getChildren().forEach((c) => c.dispose())
    // null out disposed voxel mesh to ensure a new one is generated next time
    this.voxelMesh = undefined
    this.glassMesh = undefined
    this.colliderVoxels = null

    this.disconnect()
    this.featuresList = []
    this.field = undefined
    this.transform.dispose()
    this.parentNode.dispose()
  }

  async activate() {
    if (window.main?.stream && !this.preview) {
      window.main.stream.add(this)
      return
    }
    for (const step of this.build()) await step.run()
  }

  stop() {
    this.featureEpoch++
    this.floorReady = false
    for (const feature of this.featuresList) feature.cancel()
    this.voxelFieldGen++
    this.featuresActive = false
    this.disconnect()
    this.unregisterPhysics()
  }

  *release(): Generator<StreamStep> {
    while (this.featuresList.length) {
      const feature = this.featuresList.pop()!
      yield { run: () => feature.dispose() }
    }
  }

  *build(): Generator<StreamStep> {
    yield* this.release()
    if (!this.loaded) yield { run: () => this.generate(), wait: true }
    if (!this.loaded) {
      this.floorReady = true
      return
    }
    this.registerPhysics()
    this.featuresActive = true
    this.budget.reset()
    if (!this.preview) this.behaviours ??= new LuaBehaviours(this)
    const epoch = this.featureEpoch
    const sources = new Map<string, Promise<Feature>>()
    const groups = new Map<string, Promise<Feature>>()
    for (const feature of this.features) if (feature) feature.uuid ||= uuid()
    for (const description of featureOrder(this.features)) {
      yield {
        run: () => {
          if (!this.features.includes(description) || this.getFeatureByUuid(description.uuid!)) return
          const key = instanceKey(description)
          const source = key ? sources.get(key) : undefined
          const parent = description.groupId ? groups.get(description.groupId) : undefined
          const create = (root?: Feature) => {
            if (epoch !== this.featureEpoch || !this.features.includes(description)) return Promise.resolve(undefined as any)
            return this.createFeature(description, root?.disposed ? undefined : root)
          }
          const creation =
            source || parent ? Promise.all([source?.catch(() => undefined), parent?.catch(() => undefined)]).then(([root]) => (window.main?.stream && !this.preview ? window.main.stream.commit(() => create(root)) : create(root))) : create()
          if (key && !source) sources.set(key, creation)
          if (description.type === 'group') groups.set(description.uuid!, creation)
          // Previews run steps serially without the world stream's per-feature recovery.
          if (this.preview) return creation.catch((error) => console.warn(`Parcel ${this.id} preview feature ${description.type} failed`, error))
          return creation
        },
      }
    }
    yield { run: () => this.finishFeatures(), wait: true }
  }

  onContextClick() {
    // console.log('not implemented')
    // window.ui?.parcelTabs?.openDefaultTab()
    return true
  }

  carve(voxels: [number, number, number][]) {
    if (!this.field || !voxels.length) return
    this.setField(voxels, 0)
    this.refreshVoxels()
  }

  set(listOfVectors: [x: number, y: number, z: number][], value: number) {
    if (!this.field) {
      // this might not be loaded because the user has just logged in
      this.loadField()
    }

    this.setField(listOfVectors, value)

    if (this.fieldUpdateTimeout) {
      clearTimeout(this.fieldUpdateTimeout)
    }

    this.fieldUpdateTimeout = setTimeout(() => {
      this.voxels = this.field ? getVoxelsFromBuffer(this.field.data.buffer) : undefined

      this.sendFieldChange(listOfVectors, value)
      this.refreshVoxels()
    }, 5)
  }

  async reload(cb: any = null) {
    this.disconnect()

    let url = `/grid/parcels/${this.id}/`

    if (process.env.NODE_ENV !== 'production') {
      url = process.env.ASSET_PATH + url
    }

    this.loading = true

    const res = await fetch(url, {
      method: 'get',
      cache: 'no-store',
    })
    if (!res.ok) throw res
    const r = (await res.json()) as ApiParcelMessage
    if (!r.success) {
      return
    }

    const data = { ...r.parcel } as any
    const sandbox = data.sandbox
    delete data.sandbox
    Object.assign(this, data)
    ;(this.summary as any).sandbox = !!sandbox

    this.loaded = true
    this.loading = false

    // console.log(`[parcel-${this.id}] Reloaded parcel`)
    this.loadField()
    this.regenerate()
    this.refreshPalette()

    // allow bringing up of build menu
    if (this.canEdit && !window.user.parcels.includes(this)) {
      window.user.parcels.push(this)
    }

    if (typeof cb === 'function') {
      cb()
    }
  }

  async resave() {
    const features: Record<string, FeatureRecord> = {}
    for (const f of this.featuresList) {
      if (f.uuid) features[f.uuid] = f.description
    }
    this.sendPatch({ features })
    await this.reload()
  }

  async compile() {
    const { runCompile } = await import('./parcel-compile')
    await runCompile(this)
  }

  afterUserChange() {
    this.featuresList.forEach((f) => {
      f.afterUserChange()
    })
  }

  authFromSocket(auth: string | undefined) {
    this.socketAuth = auth
    if (this.canEdit && !window.user.parcels.includes(this)) {
      window.user.parcels.push(this)
    } else if (!this.canEdit && window.user.parcels.includes(this)) {
      // remove parcel from `parcels` array
      const i = window.user.parcels.indexOf(this)
      window.user.parcels.splice(i, 1)
    }
  }

  isExternalFeatureInParcel(feature: Feature) {
    this.syncWorldBounds()
    const featureInsideParentParcel = feature.parcel.contains(feature.positionInGrid)
    const featureInsideOurParcel = this.featureBounds.intersectsPoint(feature.absolutePosition)
    return featureInsideOurParcel && !featureInsideParentParcel
  }

  playSound(id: number, position: Feature | BABYLON.Vector3 | any) {
    if (!this.soundSprite) {
      console.warn('Sound sprite not loaded')
      return
    }

    if (id < 16) {
      // play an individual sprite
      const sound = this.soundSprite.clone()
      if (!sound) {
        console.warn('Sound sprite clone failed!')
        return
      }
      Parcel.audio?.addToParcelBus(sound)

      if (position instanceof Feature) {
        sound.setPosition(position.absolutePosition)
      } else if (position instanceof BABYLON.Vector3) {
        sound.setPosition(position)
        // or should position be relative to the parcel????
      } else {
        if (this.scene.activeCamera) sound.setPosition(cameraPosition(this.scene))
      }

      // console.log('playing sound', id * SPRITE_SLICE_DURATION, SPRITE_SLICE_DURATION)
      sound.play(0, id * SPRITE_SLICE_DURATION, SPRITE_SLICE_DURATION)
    }
  }

  /**
   * Tests that a point is in this strict parcel bounds (in grid coordinates).
   * Compared in grid space on purpose: the cached BoundingBox's world vectors are computed once at load.
   */
  contains(pointInGrid: BABYLON.Vector3): boolean {
    return pointInGrid.x >= this.x1 && pointInGrid.x <= this.x2 && pointInGrid.y >= this.y1 && pointInGrid.y <= this.y2 && pointInGrid.z >= this.z1 && pointInGrid.z <= this.z2
  }

  nerfTriggers() {
    this.featuresList?.map((feature: Feature) => {
      if (!feature.description.isTrigger) {
        return
      }
      // console.log(feature.type, ' Nerfing trigger.')
      feature.removeAllTriggers()
    })
  }

  needsCustomMaterial(): boolean {
    if (this.tileset) return true
    if (Array.isArray(this.palette) && this.palette.length != 0) {
      if (this.palette.length !== defaultColors.length) return true
      if (!this.palette.every((v: string, k: number) => v == defaultColors[k])) return true
    }
    return !!this.brightness && this.brightness !== 1
  }

  /**
   * Convert the given positionInParcel to the given voxel coordinate
   */
  private voxelCoordFromPositionInParcel(pos: BABYLON.Vector3): [number, number, number] | null {
    if (!this.voxelMesh) {
      return null
    }
    if (!this.field) {
      return null
    }

    const voxelIndex = pos
      .subtract(this.voxelMesh.position)
      .subtractFromFloats(0.25, 0.75, 0.25) // this is the point at which points in the voxelmesh start
      .scale(1 / VoxelSize)
      .floor()
      .asArray() as [number, number, number]

    // Bounds checking
    // TS can't handle C-style for loops with --noUncheckedIndexedAccess: https://github.com/microsoft/TypeScript/pull/39560
    for (const i of [0, 1, 2] as const) {
      if (voxelIndex[i] < 0 || voxelIndex[i] >= (this.field.shape[i] ?? 0)) {
        return null
      }
    }

    return voxelIndex
  }

  private sendFieldChange(fieldChange: [number, number, number][], value: number) {
    if (this.autobuilt) {
      this.sendPatch({
        voxels: this.voxels,
      })
    } else {
      // We never have a selection of multiple voxels of different colors/textures;
      // so instead of sending [number,number,number,number][], we send [number,number,number] and a value.
      this.sendPatch({
        voxels: { positions: fieldChange, value },
      })
    }
  }

  private sendBrightness() {
    // Send false to force the operational transformer to update the key
    this.sendPatch({
      brightness: this.brightness || 1,
    })
  }

  private sendPalette() {
    this.sendPatch({
      palette: this.palette,
    })
  }

  private featureToCamera(description: FeatureRecord): BABYLON.Vector3 {
    if (description.position) {
      return this.toCamera().subtract(BABYLON.Vector3.FromArray(tidyVec3(description.position)))
    }
    return this.toCamera()
  }

  private refreshPalette() {
    if (!this.voxelMesh) {
      return
    }

    const material = this.voxelMesh.material
    if (!material) return

    // regenerate if we are still using greedy blocks so that we don't change the pallet of surrounding parcels
    if (isShared(material)) return this.refreshVoxels()

    const palette = this.paletteColors

    // realistic lighting (clean mesh): rewrite vertex colors from stored lighting * palette
    if (applyCleanPalette(this.voxelMesh, palette)) {
      if (this.glassMesh) applyCleanPalette(this.glassMesh, palette)
      // stained spill is baked into light RGB - rebake so walls pick up new tint
      this.refreshVoxels()
      return
    }
  }

  /**
   * There is a race condition with parcel.onEnter() where the parcel is entered before the features are generated;
   * This means the features' onEnter() will never fire.
   * @param f
   */
  private onFeatureCreated = (f: Feature) => {
    if (this.entered && f.onEnter) {
      f.onEnter()
    }
  }

  private finishFeatures = () => {
    // bail if the parcel gets deactivated before we finish the load
    if (!this.featuresActive) return
    this.floorReady = true

    if (isMobile()) {
      this.scene.clearCachedVertexData()
      this.scene.cleanCachedTextureBuffer()
    }

    // Boot the behaviour runtime once features are in scene.
    if ((this.entered || this.featuresActive) && this.behaviours && !this.behaviours.connected) {
      this.behaviours.init().catch((err) => console.error('[behaviours] init', err))
    }
  }

  private disconnect() {
    if (this.behaviours) {
      this.behaviours.dispose()
      this.behaviours = null
    }
  }

  private regenerate() {
    if (!this.loaded) return
    if (this.featuresActive) window.main?.stream.rebuild(this)
    this.generate().then()
  }

  async generateVoxelField() {
    if (!this.voxels || this.voxels.trim() === '') {
      console.debug(`Skipping meshing for parcel ${this.id} - no voxel data`)
      return
    }

    if (!this.field) {
      this.loadField()
    }
    if (!this.field) return

    const gen = ++this.voxelFieldGen

    const live = this.featuresList?.filter((f) => f.type === 'lantern').map((f) => f.description) ?? []
    const lanterns = (live.length ? live : this.features.filter((f) => f?.type === 'lantern')) as LanternRecord[]

    // Y matches setVoxelMesh so voxel.ts pick/place math is correct
    const off: [number, number, number] = [-this.width / 4 + 0.25, -0.75 + this.ZFightingNudge, -this.depth / 4 + 0.25]
    const pending = !!(this.tileset && !this.tilesetTexture)
    const { opaque, glass } = await buildCleanMesh(this.field, lanterns, this.scene, off, this.id, this.paletteColors, this.tilesetTexture ?? (pending ? createWhiteTexture(this.scene) : undefined), () => gen === this.voxelFieldGen)
    if (gen !== this.voxelFieldGen) {
      this.disposeGeneratedMeshes(opaque, glass)
      return
    }
    if (pending) {
      const mat = opaque.material as BABYLON.StandardMaterial
      // Load the atlas png directly - NOT through fetchTexture. The compressed .ktx
      // variants ignore invertY (orientation is baked at compression time), so the
      // atlas comes back flipped and every voxel gets the wrong tile row. Third time
      // this bug has shipped: invertY on the tileset must stay false.
      const src = tilesetRuntimeUrl(this.tileset!)
      const tex = new BABYLON.Texture(src, this.scene, false, false, BABYLON.Texture.TRILINEAR_SAMPLINGMODE, () => {
        if (gen !== this.voxelFieldGen) {
          tex.dispose()
          return
        }
        this.tilesetTexture = tex
        if (opaque.material === mat) mat.diffuseTexture = tex
      })
    }
    this.voxelMesh?.dispose()
    this.voxelMesh = opaque
    opaque.parent = this.transform
    opaque.position.set(off[0], off[1], off[2])
    opaque.isPickable = true
    opaque.freezeWorldMatrix()
    this.setGlassMesh(glass, { pickable: true })
    if (this.glassMesh) {
      this.glassMesh.position.set(off[0], off[1], off[2])
      this.glassMesh.freezeWorldMatrix()
    }
    if (this.field) {
      this.colliderVoxels = voxelCollider(this.field)
      this.registerPhysics()
    }
    this.dispatchEvent(createEvent('MeshLoaded', opaque))
  }

  private disposeGeneratedMeshes(...meshes: (BABYLON.Mesh | null | undefined)[]) {
    for (const mesh of meshes) {
      if (!mesh) continue
      if (mesh.material && !isShared(mesh.material)) mesh.material.dispose()
      mesh.dispose()
    }
  }

  private setField = (listOfVectors: [number, number, number][], value: number) => {
    if (!this.field) throw new Error('Cannot set field on parcel without field')

    for (const vector of listOfVectors) {
      this.field.set(...vector, value)
    }
  }

  private setVoxelMesh(mesh: BABYLON.Nullable<BABYLON.Mesh>, cfg?: { pickable: boolean }) {
    // Don't dispose cached/shared materials - they're used by other parcels
    if (this.voxelMesh?.material && !isShared(this.voxelMesh.material)) {
      this.voxelMesh.material.dispose()
    }
    this.voxelMesh?.dispose()
    if (!mesh) {
      return
    }
    this.voxelMesh = mesh
    this.setCommonMeshProperties(this.voxelMesh, cfg)
    this.voxelMesh.position.set(-this.width / 4, -(1 + this.ZFightingNudge), -this.depth / 4)
    mesh.freezeWorldMatrix()
  }

  private setGlassMesh(mesh: BABYLON.Nullable<BABYLON.Mesh>, cfg?: { pickable: boolean }) {
    // Don't dispose cached/shared materials - they're used by other parcels
    if (this.glassMesh?.material && !isShared(this.glassMesh.material)) {
      this.glassMesh.material.dispose()
    }
    this.glassMesh?.dispose()
    if (!mesh) {
      return
    }
    this.glassMesh = mesh
    this.setCommonMeshProperties(this.glassMesh, cfg)
    this.glassMesh.position.set(-this.width / 4, -(1 + this.ZFightingNudge), -this.depth / 4)
    mesh.freezeWorldMatrix()
  }

  private physicsKey() {
    return `parcel-${this.id}`
  }

  private colliderOrigin() {
    // matches the old invisible collider mesh offset relative to parcel.transform
    const t = this.transform.position
    return {
      x: t.x - this.width / 4 + 0.25,
      y: t.y - 0.25,
      z: t.z - this.depth / 4 + 0.25,
    }
  }

  private registerPhysics() {
    if (!this.colliderVoxels || this.colliderVoxels.length < 3) {
      removeCollider(this.physicsKey())
      return
    }
    addVoxels(this.physicsKey(), this.colliderVoxels, this.colliderOrigin())
  }

  private unregisterPhysics() {
    removeCollider(this.physicsKey())
  }

  private setCommonMeshProperties(mesh: BABYLON.Mesh, cfg?: { pickable: boolean }) {
    mesh.parent = this.transform
    mesh.isPickable = cfg?.pickable || false
    mesh.setEnabled(true)
  }
}
