import { applySkin } from '../common/helpers/utils'
import type { ApiAvatarMessage } from '../common/messages/api-avatars'
import { app } from '../web/src/state'
import { stringEllipsisInCanvas } from '../web/src/utils'
import { AvatarAttachmentManager } from './attachment-manager'
import { AudioEngine } from './audio/audio-engine'
import { Footsteps } from './audio/footsteps'
import Stick from './controls/utils/stick'
import { Animations, AvatarAnimations, loadAnimation } from './avatar-animations'
import type Connector from './connector'
import { AVATAR_VIEW_DISTANCE } from './constants'
import { Entity } from './entity'
import { MeshExtended } from './features/feature'
import type Parcel from './parcel'
import { emote } from './utils/emote'
import { resolveUgc } from './utils/helpers'
import { Transform } from './utils/transform'
import { Bubble } from './chat'
import { chatStyle } from './utils'
import { humanoidBones } from './vrm-bones'

const ANONYMOUS_NAME = 'anon'

enum LoadState {
  None,
  Loading,
  Loaded,
}

export type AvatarRecord = import('../common/messages').AvatarIdentity

const AVATAR_HEIGHT = 1.6
const AVATAR_NAME_OFFSET = 0.5

// distance in meters from camera that we play sounds for this avatar
const SOUND_DISTANCE = 20

export default class Avatar extends Entity {
  private static woody: BABYLON.AssetContainer | undefined
  private static awaitingRootAvatarLoading: (() => void)[] = []
  private static rootAvatarLoadState = LoadState.None
  private static vrmCache = new Map<string, Promise<{ container: BABYLON.AssetContainer; humanoid: Record<string, string> } | null>>()
  skeleton: BABYLON.Skeleton | null = null
  humanoid?: Record<string, string>
  private readonly _description: AvatarRecord
  private readonly _uuid: string
  private armatureMesh: BABYLON.Mesh | null = null
  private neckBone: BABYLON.Bone | undefined
  private feet: BABYLON.Bone[] = []
  private nameMesh: BABYLON.Mesh | null = null
  private nameTexture: BABYLON.DynamicTexture | null = null
  private voiceMesh: BABYLON.Mesh | null = null
  private voiceTexture: BABYLON.DynamicTexture | null = null
  private collider: MeshExtended | undefined
  private _bubble: Bubble | null = null
  private typingTimer: NodeJS.Timeout | undefined
  private isTyping = false
  private showNameTag = true
  private _inConga = false
  /** UGC VRM src from the avatar record (ugc://...). */
  private _src: string | null = null
  /** Local preview override; undefined means use _src. */
  private _previewSrc: string | null | undefined = undefined
  private previewContainer?: BABYLON.AssetContainer
  /** Remote: uuid of the avatar they follow in conga (from multiplayer). Local unused. */
  private _congaFollowsUuid: string | null = null
  /** Remote drive visual: temporary megavox mesh under this avatar while they drive. */
  private _vehicle: import('../common/messages').AvatarVehiclePayload | null = null
  stick?: number[]
  private womp?: Stick
  private _vehicleMesh: BABYLON.AbstractMesh | null = null
  private _vehicleLoadKey: string | null = null
  private _vehicleLoadGen = 0
  private footsteps?: Footsteps

  constructor(scene: BABYLON.Scene, joined: number, uuid: string, description: AvatarRecord, isUser = false) {
    super(scene, null, joined)
    this._uuid = uuid
    this._description = description
    if (isUser) {
      this._isUser = true
      this.tickRate = 1000 / 60
    }
  }

  tpose() {
    this.animationOverride = Animations.Tpose

    setTimeout(() => {
      this.skeleton?.returnToRest()
    }, 1000)
  }

  private static get audio(): AudioEngine | undefined {
    return window._audio
  }

  /**
   * returns the connector of this avatar.
   * @returns Connector
   */
  private static get connector(): Connector {
    return window.connector
  }

  private _lastSeen = Date.now()

  public get lastSeen() {
    return this._lastSeen
  }

  set nametag(visible: boolean) {
    if (visible && !this.showNameTag) {
      this.addName()
    }

    if (!visible && this.showNameTag) {
      this.disposeName()
    }

    this.showNameTag = visible
  }

  get isAnon() {
    return this.name === 'anon'
  }

  get src() {
    return this._previewSrc !== undefined ? this._previewSrc : this._src
  }

  /** Preview a VRM on the local avatar without saving. Pass null to preview Woody. */
  wearPreview(src: string | null) {
    this._previewSrc = src
    return this.loadAvatarMesh()
  }

  /** Drop preview override and reload from saved src. */
  clearPreview(src = this._src) {
    const current = this.src
    this._src = src
    this._previewSrc = undefined
    if (current !== src) void this.loadAvatarMesh()
  }

  protected _isUser = false

  /**
   * return whether or not the current avatar is the user.
   * @returns Boolean
   */
  get isUser(): boolean {
    return this._isUser
  }

  _attachmentManager: AvatarAttachmentManager | null = null

  get attachmentManager(): AvatarAttachmentManager | null {
    return this._attachmentManager
  }

  get description(): AvatarRecord {
    return this._description
  }

  private _avatarMesh: BABYLON.Mesh | null = null

  get avatarMesh(): BABYLON.Mesh | null {
    return this._avatarMesh
  }

  private _material: BABYLON.StandardMaterial | null = null

  get material(): BABYLON.StandardMaterial | null {
    return this._material
  }

  private _color = '#eee'

  get color(): string {
    return this._color
  }

  get uuid() {
    return this._uuid
  }

  /**
   * Get display name
   * @returns {string} name, truncated wallet ID or 'anonumous'
   */
  get name() {
    return this._description?.name || this._description?.wallet?.substring(0, 10) || ANONYMOUS_NAME
  }

  /**
   * Get Avatar's wallet
   * @returns {string} a hex string.
   */
  get wallet(): string | undefined {
    return this._description.wallet ?? undefined
  }

  get inConga(): boolean {
    return this._inConga
  }

  set inConga(value: boolean) {
    if (this._inConga === value) return
    this._inConga = value
    this.redrawName()
    if (value && this.nameMesh) {
      this.nameMesh.metadata = { isAvatarPart: true, avatar: this }
      ;(this.nameMesh as any).cvOnLeftClick = () => {
        window.connector.sendMessage(`/conga ${this.name}`)
      }
    } else if (!value && this.nameMesh) {
      delete (this.nameMesh as any).cvOnLeftClick
    }
  }

  get congaFollowsUuid(): string | null {
    return this._congaFollowsUuid
  }

  set congaFollowsUuid(value: string | null | undefined) {
    this._congaFollowsUuid = value ?? null
  }

  get vehicle(): import('../common/messages').AvatarVehiclePayload | null {
    return this._vehicle
  }

  set vehicle(value: import('../common/messages').AvatarVehiclePayload | null | undefined) {
    const next = value ?? null
    const prev = this._vehicle
    const prevKey = this._vehicleLoadKey
    this._vehicle = next
    if (prev && (prev.featureUuid !== next?.featureUuid || prev.homeParcelId !== next?.homeParcelId)) this.restoreHomeParkedCar(prev)
    if (!next) {
      this.clearVehicleMesh()
      return
    }
    // always draw a ghost for remotes — moving the lot megavox shears/stretches it for bystanders
    this.hideHomeParkedCar(next)
    const key = `${next.voxUrl}|${next.scale.map((n) => Number(n).toFixed(3)).join(',')}`
    if (key !== prevKey) void this.ensureVehicleMesh(next, key)
    this.syncVehicleMeshPose()
  }

  private findHomeDriveable(payload: import('../common/messages').AvatarVehiclePayload) {
    try {
      const parcel = window.grid?.parcels?.get?.(payload.homeParcelId) || [...(window.grid?.parcels?.values?.() || [])].find((p: any) => p.id === payload.homeParcelId)
      return parcel?.featuresList?.find((x: any) => x?.uuid === payload.featureUuid && x?.type === 'ride') as any
    } catch {
      return null
    }
  }

  private hideHomeParkedCar(payload: import('../common/messages').AvatarVehiclePayload) {
    try {
      const f = this.findHomeDriveable(payload)
      if (f) f.setParkedVisible?.(false)
    } catch {}
  }

  private restoreHomeParkedCar(payload: import('../common/messages').AvatarVehiclePayload) {
    try {
      const f = this.findHomeDriveable(payload)
      if (f && !f.driverUuid) f.setParkedVisible?.(true)
    } catch {}
  }

  private clearVehicleMesh() {
    this._vehicleLoadGen++
    this._vehicleLoadKey = null
    this._vehicleMesh?.dispose()
    this._vehicleMesh = null
  }

  private async ensureVehicleMesh(payload: import('../common/messages').AvatarVehiclePayload, key: string) {
    const gen = ++this._vehicleLoadGen
    this._vehicleLoadKey = key
    try {
      const { voxImporter } = await import('../common/vox-import/vox-import')
      const Config = (await import('../common/config')).default
      const url = payload.voxUrl ? Config.voxModelURL(payload.voxUrl, undefined, 'megavox') : `${process.env.ASSET_PATH}/models/vox-five.vox`
      const mesh = await voxImporter().import(url, {
        megavox: true,
        signal: new AbortController().signal,
      })
      if (gen !== this._vehicleLoadGen) {
        mesh.dispose()
        return
      }
      this._vehicleMesh?.dispose()
      this._vehicleMesh = mesh
      mesh.isPickable = false
      mesh.rotationQuaternion = null
      mesh.setEnabled(true)
      mesh.isVisible = true
      const clamp = (n: number) => {
        const v = Math.abs(Number(n))
        if (!Number.isFinite(v) || v < 1e-4) return 1
        return Math.min(64, v)
      }
      mesh.scaling.set(clamp(payload.scale[0]), clamp(payload.scale[1]), clamp(payload.scale[2]))
      // sibling of avatar at scene root (assign parent — setParent preserve-world shears scale)
      const root = this.node.parent
      mesh.parent = root
      this.syncVehicleMeshPose()
    } catch (e) {
      console.warn('vehicle ghost load failed', e)
    }
  }

  private syncVehicleMeshPose() {
    const mesh = this._vehicleMesh
    const v = this._vehicle
    if (!mesh || !v || !this.hasPosition) return
    mesh.rotationQuaternion = null
    mesh.setEnabled(true)
    mesh.isVisible = true
    // keep parent + scale fixed — only pose
    if (mesh.parent !== this.node.parent) mesh.parent = this.node.parent
    // the driver broadcasts their seat position (camera rides driveSeatOffset in car space).
    // car origin = seat - yaw-rotated scaled seat offset (same math as the driver, in reverse)
    const seat = v.seat || [0, 1.2, 0]
    const sx = seat[0] * mesh.scaling.x
    const sy = seat[1] * mesh.scaling.y
    const sz = seat[2] * mesh.scaling.z
    const cos = Math.cos(v.yaw)
    const sin = Math.sin(v.yaw)
    mesh.position.copyFrom(this.position)
    mesh.position.x -= sx * cos + sz * sin
    mesh.position.y -= sy
    mesh.position.z -= sz * cos - sx * sin
    mesh.rotation.set(0, v.yaw, 0)
  }

  get main() {
    return window.main
  }

  static ensureRootAvatar(scene: BABYLON.Scene): Promise<void> {
    return new Promise((resolve) => {
      if (Avatar.rootAvatarLoadState === LoadState.Loaded) {
        resolve()
      } else if (Avatar.rootAvatarLoadState === LoadState.Loading) {
        // these will all be called once the avatar has been loaded
        Avatar.awaitingRootAvatarLoading.push(resolve)
      } else {
        Avatar.loadRootAvatar(scene).then(resolve)
      }
    })
  }

  private static async loadRootAvatar(scene: BABYLON.Scene) {
    if (Avatar.rootAvatarLoadState !== LoadState.None) return
    Avatar.rootAvatarLoadState = LoadState.Loading

    const woody = await loadAvatarContainer(scene, 'avatar.glb')
    const animationsLoadedPromise = loadAnimation(scene)

    Avatar.woody = woody

    await animationsLoadedPromise

    Avatar.rootAvatarLoadState = LoadState.Loaded

    // resolve all of the pending ensureRootAvatar callbacks
    while (Avatar.awaitingRootAvatarLoading.length) {
      Avatar.awaitingRootAvatarLoading.shift()!()
    }
  }

  /**
   * Display three dots in the chat bubble
   * Mainly used when the avatar is typing
   * @returns {void} void
   */
  displayTyping() {
    // display the typing icon for 5 seconds
    clearTimeout(this.typingTimer)
    this.isTyping = true
    this.redrawName()
    this.typingTimer = setTimeout(() => {
      this.isTyping = false
      this.redrawName()
    }, 5e3)
  }

  async onAvatarChanged(cacheKey?: number) {
    if (!this.isLoaded()) {
      return
    }
    const wallet = this.wallet
    const updates = wallet ? await this.fetch(wallet, cacheKey) : null

    if (!updates) {
      return
    }

    this.loadAvatarMesh()

    if (updates.costume_id && this._attachmentManager) {
      this._attachmentManager.loadCostume(undefined, updates.costume_id)
    }
  }

  highlight = () => {
    this.redrawName(true)
  }

  unhighlight = () => {
    this.redrawName(false)
  }

  /**
   * Method to add events (clicks) to an avatar.
   * This uses the collider mesh.
   * @returns {void} void
   */
  addEvents() {
    if (!this.collider) {
      return
    }

    if (!this.collider.actionManager) {
      this.collider.actionManager = new BABYLON.ActionManager(this.scene)
    }

    this.collider.cvOnLeftClick = (_pickingInfo) => {
      // Avatars no longer dispatch clicks into the scripting runtime - behaviours
      // attach to features, not avatars.
    }
  }

  setSkin(svg: string) {
    if (this._material) applySkin(this._material, svg)
  }

  /**
   * Generates the avatar.
   */
  async load() {
    if (this.state === 'loading') {
      return
    }
    try {
      if (this.isUser) {
        // avatar is anon on spawn and then we load the stuff;
        // This is to make sure we're not waiting for the MP response if the avatar is the user's
        const wallet = this.wallet
        if (wallet) {
          try {
            await this.fetch(wallet)
          } catch {
            // fail soft - woody is fine
          }
        }
        await this.loadAvatarMesh()
      } else {
        // we need to set this here because the this.fetch is asynchronous and there is a race condition with Connector.loadUnloadAvatars()
        // that could cause two running load() at the same time
        this.state = 'loading'
        const wallet = this.wallet
        if (wallet) {
          await this.fetch(wallet)
        }

        await this.loadAvatarMesh()
      }
    } catch (e) {
      console.error('Error loading avatar, disposing', e)
      this.disposeLocal()
    }
  }

  /**
   * Generate particles around the avatar with the given emoji.
   * @param {string} emoji the emoji to display
   * @param {BABYLON.Vector3} [position] position to display the emoji.
   * @param {boolean} [playSound] should a sound be played
   * @returns {void} void
   */
  emote(emoji: string, position: BABYLON.Vector3 | null = null, playSound = false, burst = false) {
    if (!this.isLoaded()) {
      return
    }

    if (playSound && this.distanceFromCamera < SOUND_DISTANCE) {
      // only play emote sound spatially if it's not from the current player
      Avatar.audio?.playSound('avatar.emote', !this._isUser, position || this.position)
    }

    const origin = position || this.node.absolutePosition
    origin.subtractInPlace(new BABYLON.Vector3(0, 0.3, 0))

    const nicerLooking = Avatar.connector.getNearbyAvatarsToSelf().length <= 50
    emote(emoji, origin, this.scene, nicerLooking, burst ? 60 : undefined)
  }

  onContextClick() {
    window.persona?.voiceChat?.toggleLocalMute(this.uuid)
    return true
  }

  private _mutedColors: { diffuse: BABYLON.Color3; emissive: BABYLON.Color3 } | null = null

  // muted = red body + stripped wearables ("muted red anon"), fully reversible with no re-fetch
  setMuted(b: boolean) {
    const m = this._material
    if (!m) return
    if (b) {
      if (!this._mutedColors) {
        this._mutedColors = { diffuse: m.diffuseColor.clone(), emissive: m.emissiveColor.clone() }
      }
      m.diffuseColor.set(1, 0, 0)
      m.emissiveColor.set(0.3, 0, 0)
      this._attachmentManager?.hideAllWearables()
    } else {
      if (this._mutedColors) {
        m.diffuseColor.copyFrom(this._mutedColors.diffuse)
        m.emissiveColor.copyFrom(this._mutedColors.emissive)
        this._mutedColors = null
      }
      this._attachmentManager?.showAllWearables()
    }
  }

  disposeLocalAndRemote = () => {
    this.teleportFX(this.absolutePosition, 'avatar.leave')
    this.disposeLocal()
  }

  show() {
    if (this.armatureMesh && this.armatureMesh.visibility !== 1) {
      this.armatureMesh.visibility = 1
      if (this._avatarMesh) {
        this._avatarMesh.visibility = 1
        this._avatarMesh.getChildMeshes().forEach((m) => {
          m.visibility = 1
        })
      }
      if (this.nameMesh) this.nameMesh.visibility = 1
      this._attachmentManager?.showAllWearables()
    }
  }

  hide() {
    if (this.armatureMesh && this.armatureMesh.visibility !== 0) {
      this.armatureMesh.visibility = 0
      if (this._avatarMesh) {
        this._avatarMesh.visibility = 0
        this._avatarMesh.getChildMeshes().forEach((m) => {
          m.visibility = 0
        })
      }
      if (this.nameMesh) this.nameMesh.visibility = 0
      this._attachmentManager?.hideAllWearables()
    }
  }

  disposeName() {
    if (!this.nameMesh) {
      return
    }

    this.nameMesh.dispose()
    this.nameMesh = null
  }

  // little mic chip above the nameplate: dim when voice is on, green pulse while speaking, red when muted, gone when off.
  setVoiceState(state: 'off' | 'on' | 'muted' | 'speaking', level = 0) {
    if (state === 'off') {
      this.voiceMesh?.setEnabled(false)
      return
    }
    if (!this.voiceMesh) this.makeVoiceMesh()
    const mesh = this.voiceMesh
    if (!mesh) return
    mesh.setEnabled(true)
    const mat = mesh.material as BABYLON.StandardMaterial | null
    if (mat) {
      if (state === 'muted') mat.emissiveColor.set(1, 0.25, 0.25)
      else if (state === 'speaking') mat.emissiveColor.set(0.25, 1, 0.4)
      else mat.emissiveColor.set(0.7, 0.7, 0.7)
    }
    // pulse with how loud you are while speaking; sit still otherwise. (-s y: the neck bone is mirrored, see addName)
    const s = 0.9 * (state === 'speaking' ? 1 + Math.min(level, 1) * 0.5 : 1)
    mesh.scaling.set(s, -s, s)
  }

  private makeVoiceMesh() {
    if (this.voiceMesh || !this.neckBone || !this._avatarMesh) return
    const tex = new BABYLON.DynamicTexture('avatar/voice', { width: 128, height: 128 }, this.scene, true)
    tex.hasAlpha = true
    const ctx = tex.getContext()
    if (ctx) {
      ctx.clearRect(0, 0, 128, 128)
      //@ts-ignore
      ctx.textAlign = 'center'
      //@ts-ignore
      ctx.textBaseline = 'middle'
      ctx.font = '96px sans-serif'
      ctx.fillStyle = '#fff'
      ctx.fillText('🎤', 64, 72)
    }
    tex.update()
    this.voiceTexture = tex

    const mesh = BABYLON.MeshBuilder.CreatePlane('avatar/voice', { size: 0.3 }, this.scene)
    mesh.billboardMode = BABYLON.Mesh.BILLBOARDMODE_Y
    mesh.metadata = { isAvatarPart: true }
    mesh.position.set(0, -AVATAR_NAME_OFFSET - 0.28, 0) // sit just above the nameplate
    mesh.attachToBone(this.neckBone, this._avatarMesh)
    mesh.addLODLevel(AVATAR_VIEW_DISTANCE, null)

    const mat = new BABYLON.StandardMaterial('avatar/voice', this.scene)
    mat.blockDirtyMechanism = true
    mat.emissiveTexture = tex
    mat.opacityTexture = tex
    mat.diffuseColor = new BABYLON.Color3(0, 0, 0)
    mat.specularColor = new BABYLON.Color3(0, 0, 0)
    mat.disableLighting = true
    mat.sideOrientation = BABYLON.Mesh.DOUBLESIDE // visible from any angle, like the nameplate
    mesh.material = mat
    this.voiceMesh = mesh
  }

  /**
   * Dispose of the avatar and all the elements attached to it
   * such as: bubbles, names, mesh...
   * @returns void
   */
  public disposeLocal = () => {
    this._bubble?.dispose()
    this._bubble = null
    clearTimeout(this.typingTimer)

    this.nameMesh?.dispose()
    this.nameMesh = null

    this.voiceMesh?.dispose()
    this.voiceMesh = null
    this.voiceTexture?.dispose()
    this.voiceTexture = null

    this._material?.dispose(true, true)
    this._material = null

    this._avatarMesh?.dispose()
    this._avatarMesh = null
    this.armatureMesh?.dispose()
    this.armatureMesh = null
    this.skeleton?.dispose()
    this.skeleton = null
    this.previewContainer?.dispose()
    this.previewContainer = undefined
    this.collider?.dispose()
    this.collider = undefined

    this._attachmentManager?.dispose()
    this._attachmentManager = null

    this.footsteps?.dispose()
    this.footsteps = undefined

    this.vehicle = null

    this.womp?.root.dispose(false, true)
    this.womp = undefined
    super.dispose()
  }

  /**
   * Get avatar height
   * @returns {number} avatar height in meters
   */
  get height(): number {
    return AVATAR_HEIGHT
  }

  /**
   * Set parent for the avatar (used by pose balls)
   * @param {BABYLON.TransformNode} parent the parent node
   */
  setParent(parent: BABYLON.TransformNode): void {
    this.node.setParent(parent)
  }

  /**
   * Remove parent from the avatar
   */
  unparent(): void {
    this.node.setParent(null)
  }

  public recordSeen() {
    this._lastSeen = Date.now()
  }

  protected setTransform(i: Transform) {
    super.setTransform(i)
    // the body doesnt pitch or lean
    this.node.rotation.set(0, this.orientation.y, 0)
    // but the head pitches
    this.neckBone?.getTransformNode()?.rotationQuaternion?.copyFrom(BABYLON.Quaternion.FromEulerAngles(this._orientation.x, 0, 0))
  }

  // is used before eg. position is changed so that we can compare coming changes
  protected onBeforeUpdate(next: Readonly<Transform>) {
    if (BABYLON.Vector3.DistanceSquared(this.position, next.position) > 16 * 16 && !this.isUser) {
      this.teleportFX(this.absolutePosition, 'avatar.leave')
    }
  }

  protected onAfterUpdate(previous: Readonly<Transform>) {
    const sqrDistance = BABYLON.Vector3.DistanceSquared(this.position, previous.position)
    if (sqrDistance > 16 * 16 && !this.isUser) {
      this.teleportFX(this.absolutePosition, 'avatar.arrive')
    }

    if (this.isUser) return

    // ghost car follows the interpolated avatar every tick, not just on network updates
    this.syncVehicleMeshPose()
    if (this.stick && this.isLoaded()) {
      this.womp ??= new Stick(this.scene)
      this.womp.place(this.stick, this.absolutePosition)
      this.womp.poseArms(this, this.stick, this.absolutePosition)
    } else if (this.womp) {
      this.womp.root.dispose(false, true)
      this.womp = undefined
    }
    this.updateRemoteLocomotionAudio(previous)
  }

  private updateRemoteLocomotionAudio(previous: Readonly<Transform>) {
    if (this.distanceFromCamera >= SOUND_DISTANCE) {
      this.footsteps?.reset()
      return
    }

    const dx = this.position.x - previous.position.x
    const dz = this.position.z - previous.position.z
    const anim = this.animation?.state

    if (this.grounded && (anim === Animations.Walk || anim === Animations.Run) && !this._vehicle) {
      const audio = Avatar.audio
      const buffer = audio?.soundFx['avatar.step'].getAudioBuffer()
      if (!this.footsteps && audio && buffer) {
        const sound = audio.createSound({
          name: 'avatar.step',
          buffer,
          options: { autoplay: false, spatialSound: true, distanceModel: 'exponential', refDistance: 2, rolloffFactor: 1.5, maxDistance: SOUND_DISTANCE },
        })
        sound.attachToMesh(this.node)
        this.footsteps = new Footsteps(sound)
      }
      this.footsteps?.update(Math.hypot(dx, dz), this.scene.getEngine().getDeltaTime() / 1000)
      return
    }

    this.footsteps?.reset()
  }

  private useTeleportEffects(position: BABYLON.Vector3) {
    if (!this.isLoaded()) {
      return false
    }

    // no avatar should be spawning at position [0,0,0] it's a buggy position, and if people are idle they might be
    // kicked by the MP server and then reconnected by the client and that would spawn teleport effects for ever under
    // the origin.
    if (position.lengthSquared() === 0) {
      return false
    }

    if (this.distanceFromCamera > AVATAR_VIEW_DISTANCE) {
      return false
    }

    if (!this.lastTeleportAt) {
      return true
    }

    return Date.now() - this.lastTeleportAt >= 2000
  }

  private teleportFX(absolutePosition: BABYLON.Vector3, soundName: 'avatar.arrive' | 'avatar.leave') {
    if (!this.useTeleportEffects(absolutePosition)) {
      return
    }
    this.lastTeleportAt = Date.now()
    this.emote(soundName === 'avatar.leave' ? '💀' : '✨', absolutePosition)
    // play the leave sound from the position we are teleporting from
    const connectionDuration = Avatar.connector.connectedAt ? Date.now() - Avatar.connector.connectedAt.getTime() : 0
    if (connectionDuration > 5e3 && this.distanceFromCamera < SOUND_DISTANCE) {
      Avatar.audio?.playSound(soundName, true, absolutePosition)
    }
  }

  /**
   * Fetch avatar's information from the database includes the avatar's active costume.
   */
  private async fetch(
    wallet: string,
    cacheKey: string | number | null = null,
  ): Promise<{
    name?: string | undefined
    costume_id?: number | undefined
    src?: string | null
  } | null> {
    let url = `/api/avatars/${wallet}.json`

    // allow synchronized cache busting when loading new costumes
    if (cacheKey) {
      url += `?${cacheKey}`
    }

    const p = await fetch(url)
    if (!p.ok) throw p
    const r = (await p.json()) as ApiAvatarMessage

    const name = (r.avatar && r.avatar.name) || r.avatar?.owner?.slice(0, 10) + '...' || ANONYMOUS_NAME
    const costume = (r.avatar && r.avatar.costume) || {}
    const src = (r.avatar && r.avatar.src) || null

    let changes: { name?: string; costume_id?: number; src?: string | null } | null = null
    if (this._description.name != name) {
      changes = {
        name: name,
      }
      this._description.name = name
    }

    if (this._attachmentManager?.costume_id != costume.id) {
      // new name
      if (!changes) {
        changes = {}
      }
      changes.costume_id = costume.id
    }

    if (this._src !== src) {
      if (!changes) changes = {}
      changes.src = src
      this._src = src
    }

    return changes
  }

  private static ensureWoodyRest() {
    if (AvatarAnimations.woodyRest) return
    if (!Avatar.woody) return
    const entries = Avatar.woody.instantiateModelsToScene(() => 'woodyRest', false)
    if (entries.skeletons[0]) AvatarAnimations.cacheWoodyRest(entries.skeletons[0])
    entries.dispose()
  }

  private static loadVrm(scene: BABYLON.Scene, src: string) {
    const resolved = resolveUgc(src)
    if (!resolved) return Promise.resolve(null)
    let pending = Avatar.vrmCache.get(resolved)
    if (!pending) {
      pending = (async () => {
        try {
          const res = await fetch(resolved)
          if (!res.ok) throw new Error(`vrm fetch ${res.status}`)
          const buf = await res.arrayBuffer()
          const humanoid = humanoidBones(buf)
          const container = await new Promise<BABYLON.AssetContainer>((resolve, reject) => {
            BABYLON.SceneLoader.LoadAssetContainer(
              '',
              new Uint8Array(buf),
              scene,
              (c) => resolve(c),
              null,
              (_s, msg) => reject(msg || 'vrm load failed'),
              '.glb',
            )
          })
          // Append both distance tiers once. Instances share the buffers.
          for (const mesh of container.meshes) {
            const { voxelsLod: lod, voxelsMid } = mesh.material?.metadata?.gltf?.extras || {}
            if (!lod) continue
            const vertices = mesh.getTotalVertices()
            const indices = mesh.getIndices()
            const valid = (list: any, limit: number) => Array.isArray(list) && list.length && list.length <= limit && !(list.length % 3) && list.every((i) => Number.isInteger(i) && i >= 0 && i < vertices)
            if (!indices || !valid(lod, 15000) || lod.length >= indices.length) continue
            const mid = valid(voxelsMid, 36000) && voxelsMid.length > lod.length && voxelsMid.length < indices.length ? voxelsMid : []
            const all = new (vertices > 65535 ? Uint32Array : Uint16Array)(indices.length + lod.length + mid.length)
            all.set(indices)
            all.set(lod, indices.length)
            all.set(mid, indices.length + lod.length)
            const target = mesh as BABYLON.Mesh
            target.setIndices(all)
            mesh.subMeshes[0].indexCount = indices.length
          }
          return { container, humanoid }
        } catch (e) {
          console.error('vrm load failed', e)
          return null
        }
      })()
      if (!resolved.startsWith('blob:')) Avatar.vrmCache.set(resolved, pending)
    }
    return pending
  }

  /**
   * Loads the avatar's mesh, its collider, its name and its costume.
   */
  private async loadAvatarMesh() {
    if (this.isLoaded()) {
      this.disposeLocal()
    }

    super.load()

    const vrmSrc = this.src
    if (vrmSrc) {
      Avatar.ensureWoodyRest()
      const loaded = await Avatar.loadVrm(this.scene, vrmSrc)
      const preview = vrmSrc.startsWith('blob:')
      if (this.src !== vrmSrc) {
        if (preview) loaded?.container.dispose()
        return false
      }
      if (loaded) {
        if (preview) this.previewContainer = loaded.container
        await this.instantiateVrm(loaded.container, loaded.humanoid)
        return true
      }
      if (preview) return false
      console.error('falling back to woody')
    }

    const container = Avatar.woody

    if (!container) {
      throw new Error("Can't load woody avatar, failed loading of asset container")
    }

    const entries = container.instantiateModelsToScene(() => 'mesh', false)

    this._avatarMesh = entries.rootNodes[0] as BABYLON.Mesh
    this._avatarMesh.isPickable = false
    this._avatarMesh.getChildMeshes().forEach((m) => {
      // This is to make sure we can still click on stuff when in other avatars than Woody
      m.isPickable = false
    })
    this._avatarMesh.flipFaces()
    this._avatarMesh.metadata = { isAvatarPart: true }
    this._avatarMesh.parent = this.node

    this.armatureMesh = this._avatarMesh.getChildMeshes()[0] as BABYLON.Mesh
    this.armatureMesh.isPickable = false
    this.armatureMesh.metadata = { isAvatarPart: true }

    this._material = new BABYLON.StandardMaterial('avatar', this.scene)
    this._material.id = 'matAvatar' + this._uuid
    this.armatureMesh.material = this._material

    // Material settings
    this._material.diffuseColor.set(0.82, 0.81, 0.8)
    this._material.emissiveColor.set(0, 0, 0)
    this._material.specularPower = 1000

    if (this.isAnon) {
      this._material.diffuseColor.set(1, 1, 1)
    }

    this.finishAvatarMesh(entries.skeletons[0], false)
  }

  private async instantiateVrm(container: BABYLON.AssetContainer, humanoid: Record<string, string>) {
    const entries = container.instantiateModelsToScene(() => 'vrm', false)
    this._avatarMesh = entries.rootNodes[0] as BABYLON.Mesh
    this._avatarMesh.isPickable = false
    const meshes = this._avatarMesh.getChildMeshes()
    const costume = meshes.some((m) => m.material?.metadata?.gltf?.extras?.voxelsLod)
    const engine = this.scene.getEngine()
    let slow = false
    let since = 0
    for (const m of meshes) {
      m.isPickable = false
      m.metadata = { isAvatarPart: true }
      if (!costume || !(m instanceof BABYLON.Mesh) || m.subMeshes.length !== 1) continue
      const sub = m.subMeshes[0]
      const near = sub.indexCount
      const extra = m.getTotalIndices() - near
      const far = extra && (m.material?.metadata?.gltf?.extras?.voxelsLod?.length || 0)
      const mid = extra - far
      m.onBeforeRenderObservable.add(() => {
        const distance = this.isUser ? 0 : m.getDistanceToCamera()
        m.applyFog = distance >= 25 || this.scene.fogDensity > 0.03
        if (!far) return
        // Ignore short stalls and leave headroom before restoring detail.
        if (slow ? engine.getFps() > 45 : engine.getFps() < 30) {
          const now = performance.now()
          if (!since) since = now
          if (now - since > 1500) {
            slow = !slow
            since = 0
          }
        } else since = 0
        const distant = distance >= (slow ? 18 : 25)
        const middle = mid && distance >= (slow ? 8 : 12)
        sub.indexStart = distant ? near : middle ? near + far : 0
        sub.indexCount = distant ? far : middle ? mid : near
      })
    }
    this._avatarMesh.metadata = { isAvatarPart: true }
    // setParent preserves world yaw and cancels the heading received during loading.
    this._avatarMesh.parent = this.node
    // VRM 0.x faces -Z. The glTF root uses a quaternion and ignores rotation.y.
    this._avatarMesh.rotate(BABYLON.Axis.Y, Math.PI)

    this.armatureMesh = (meshes.find((m) => !!m.skeleton) as BABYLON.Mesh) || (meshes[0] as BABYLON.Mesh)
    if (this.armatureMesh) {
      this.armatureMesh.isPickable = false
      this.armatureMesh.metadata = { isAvatarPart: true }
    }

    const skeleton = entries.skeletons[0]
    this.finishAvatarMesh(skeleton, true, humanoid)
  }

  private finishAvatarMesh(skeleton: BABYLON.Skeleton | undefined, isVrm: boolean, humanoid?: Record<string, string>) {
    if (!this.isUser) {
      this.collider = BABYLON.MeshBuilder.CreateSphere(
        `avatar/collider`,
        {
          segments: 4,
          diameterX: 0.5,
          diameterY: 1.8,
          diameterZ: 0.5,
        },
        this.scene,
      )
      this.collider.isPickable = true
      this.collider.visibility = 0
      this.collider.metadata = { avatar: this, isAvatarPart: true, captureMoveEvents: true }
      this.collider.setParent(this.node)
    }

    this._avatarMesh?.addLODLevel(AVATAR_VIEW_DISTANCE, null)
    this.armatureMesh?.addLODLevel(AVATAR_VIEW_DISTANCE, null)
    this.collider?.addLODLevel(AVATAR_VIEW_DISTANCE, null)

    this.humanoid = humanoid
    this.skeleton = skeleton || null
    if (this.armatureMesh && this.skeleton) this.armatureMesh.skeleton = this.skeleton

    if (isVrm && this.skeleton && humanoid) {
      const hipsName = humanoid.hips
      const hipsIdx = hipsName ? this.skeleton.getBoneIndexByName(hipsName) : -1
      const hipsBone = hipsIdx >= 0 ? this.skeleton.bones[hipsIdx] : null
      const vrmHipsHeight = hipsBone ? Math.max(0.1, hipsBone.getAbsolutePosition().y) : 1
      this.animation?.retargetVrm(this.skeleton, humanoid, vrmHipsHeight)
      const headName = humanoid.head
      const headIdx = headName ? this.skeleton.getBoneIndexByName(headName) : -1
      this.neckBone = headIdx >= 0 ? this.skeleton.bones[headIdx] : undefined
    } else if (this.skeleton) {
      this.animation?.copy(this.skeleton)
      const t = this.skeleton.getBoneIndexByName('head')
      this.neckBone = this.skeleton.bones[t]
      if (!this.neckBone) {
        console.error('could not find the bone named head')
      }
    }
    const footNames = isVrm && humanoid ? [humanoid.leftFoot, humanoid.rightFoot] : ['leftfoot', 'rightfoot']
    this.feet = this.skeleton ? footNames.map((name) => this.skeleton!.bones[this.skeleton!.getBoneIndexByName(name ?? '')]).filter(Boolean) : []

    if (this.isUser) {
      if (this._avatarMesh) this._avatarMesh.alwaysSelectAsActiveMesh = true
      if (this.armatureMesh) this.armatureMesh.alwaysSelectAsActiveMesh = true
    }

    if (this.showNameTag) {
      this.addName()
    }

    this._attachmentManager = new AvatarAttachmentManager(this.scene, this, AVATAR_VIEW_DISTANCE - 1, isVrm)

    if (this.wallet) {
      this._attachmentManager.loadCostume(undefined, this._description.costumeId)
      this.addEvents()
    }

    if (this.isUser && !window.connector.controls.showSelfAvatar) {
      this.hide()
    }

    this._avatarMesh?.position.set(0, -AVATAR_HEIGHT, 0)
    this.collider?.position.set(0, -AVATAR_HEIGHT / 2, 0)

    this.loadFinished()
    if (Date.now() - this.joinedAt < 2000) {
      this.teleportFX(this.absolutePosition, 'avatar.arrive')
    }
  }

  /**
   * add the name mesh to the avatar
   * @returns void
   */
  private addName() {
    if (this.nameMesh) {
      return
    }

    if (this.isAnon) {
      return
    }

    // Make a dynamic texture
    const nameTexture = new BABYLON.DynamicTexture(
      'avatar/name-bubble',
      {
        width: 512,
        height: 128,
      },
      this.scene,
      true,
    )
    nameTexture.hasAlpha = true
    this.nameTexture = nameTexture
    this.redrawName()

    this.nameMesh = BABYLON.MeshBuilder.CreatePlane(
      'avatar/name',
      {
        width: 1,
        height: 0.25,
        sideOrientation: BABYLON.Mesh.FRONTSIDE,
      },
      this.scene,
    )
    this.nameMesh.billboardMode = BABYLON.Mesh.BILLBOARDMODE_Y
    this.nameMesh.metadata = { isAvatarPart: true }

    const s = 0.9
    // negate the x-scaling in keeping with the weird config of the neck bone
    this.nameMesh.scaling.set(s, -s, s)
    this.nameMesh.position.set(0, -AVATAR_NAME_OFFSET, 0)
    if (this.neckBone && this._avatarMesh) this.nameMesh.attachToBone(this.neckBone, this._avatarMesh)
    this.nameMesh.addLODLevel(AVATAR_VIEW_DISTANCE, null)

    const material = new BABYLON.StandardMaterial('avatar/name', this.scene)
    material.blockDirtyMechanism = true
    material.disableLighting = true
    material.emissiveColor.set(1, 1, 1)
    material.diffuseTexture = nameTexture
    material.emissiveTexture = nameTexture
    material.opacityTexture = nameTexture
    material.specularColor = new BABYLON.Color3(0, 0, 0)
    material.sideOrientation = BABYLON.Mesh.DOUBLESIDE
    material.alpha = 0.9
    this.nameMesh.material = material
  }

  addChat(text: string) {
    this._bubble?.dispose()
    this._bubble = new Bubble(this.scene, this.node, text)
  }

  // World position of foot 0 or 1, falling back to the soles when the rig has no feet.
  footPosition(i: number, out: BABYLON.Vector3) {
    const bone = this.feet[i]
    if (bone && this.armatureMesh) return bone.getAbsolutePositionToRef(this.armatureMesh, out)
    out.copyFrom(this.absolutePosition)
    out.y -= this.height - 0.1
  }

  /**
   * redraw the name of the avatar.
   * @param highlight if true, the name will appear as green (highlight that user)
   * @returns void
   */
  private redrawName(highlight = false) {
    if (!this.nameTexture) {
      return
    }

    const ctx = this.nameTexture.getContext() as CanvasRenderingContext2D
    const isHighlighted = highlight

    if (!ctx) {
      return
    }

    // clear previous render
    const size = this.nameTexture.getSize()
    ctx.clearRect(0, 0, size.width, size.height)

    //@ts-ignore
    ctx.textAlign = 'center'
    const style = chatStyle()
    ctx.font = `bold 44px ${style.font}`

    const name = stringEllipsisInCanvas(this.name + (this.isTyping ? '...' : ''), ctx, size.width - 40)

    const paddingLeftRight = 20
    const width = ctx.measureText(name).width + paddingLeftRight * 2

    const isConga = this._inConga
    ctx.fillStyle = isHighlighted ? style.accent : style.background
    ctx.beginPath()
    ctx.roundRect(256 - width / 2, 48, width, 64, 16)
    ctx.fill()

    if (isConga) {
      ctx.strokeStyle = style.color
      ctx.lineWidth = 2
      ctx.stroke()
    }

    ctx.fillStyle = style.color
    ctx.fillText(name, 256, 94)

    if (isConga) {
      ctx.font = `24px ${style.font}`
      ctx.fillStyle = style.color
      ctx.fillText('conga!', 256, 42)
    }

    this.nameTexture.update(true)
  }
}

// factory function to set up and create a avatar representing other players
export async function LoadAvatar(scene: BABYLON.Scene, joined: number, uuid: string, description: AvatarRecord): Promise<Avatar> {
  await Avatar.ensureRootAvatar(scene)
  return new Avatar(scene, joined, uuid, description)
}

export async function LoadUserAvatar(scene: BABYLON.Scene, uuid: string, description: AvatarRecord): Promise<Avatar> {
  await Avatar.ensureRootAvatar(scene)
  return new Avatar(scene, Date.now(), uuid, description, true)
}

function loadAvatarContainer(scene: BABYLON.Scene, avatarFile: string): Promise<BABYLON.AssetContainer> {
  return new Promise((resolve, reject) => {
    BABYLON.SceneLoader.LoadAssetContainer(
      `/models/`,
      avatarFile,
      scene,
      (c) => resolve(c),
      null,
      (s, msg) => reject(msg),
    )
  })
}
