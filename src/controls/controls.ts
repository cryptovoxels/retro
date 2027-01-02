import { isDesktop, isMobile, wantsGateway, wantsNoUI, wantsXR } from '../../common/helpers/detector'
import { User } from '../user'
import { encodeCoords } from '../../common/helpers/utils'
import type Grid from '../grid'
import Connector from '../connector'
import PlayerCamera from './utils/player-camera'
import PlayerBody, { WALK, RUN } from './utils/player-body'
import { isLoaded } from '../utils/loading-done'
import Feature, { MeshExtended } from '../features/feature'
import type Button from '../features/button'
import type { Ride } from '../features/vox-model'
import Avatar from '../avatar'
import { cameraPosition, cameraRotation } from '../utils/camera'
import { hasPointerLock, isFastviewBlocking } from '../../common/helpers/ui-helpers'
import { IControls } from './iControls'
import { Animations } from '../avatar-animations'
import { VOX_SCALE } from '../../common/vox-import/utils'

export const CAMERA_DISTANCE = isMobile() ? 2.5 : 1.5
export const MIN_CAMERA_DISTANCE = 0.5
export const MAX_CAMERA_DISTANCE = 10
const ISO_DISTANCE = 2
const RIDE_REACH = 2.5
const CAMERA_EASE_OUT = 1.4
const SWIM_LEVEL = -2
const MIN_COORD_Y = -10
const FALL_RESCUE_Y = -20
const FALL_RESCUE_LIFT = 64

/** Meters behind the person in front (each hop of the snake). */
const CONGA_FOLLOW_DISTANCE = 1.35
/** Extra depth when the line has stopped so the cluster is not on top of each other. */
const CONGA_STOPPED_EXTRA_BACK = 0.28
/** Max side offset per player when stopped (meters), scaled by group blend. */
const CONGA_LATERAL_PER_SLOT = 0.48

/** Stable -3..3 slot from uuid so each follower picks a different side offset when grouped. */
function congaLateralSlot(uuid: string): number {
  let h = 2166136261
  for (let i = 0; i < uuid.length; i++) {
    h ^= uuid.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (((h % 7) + 7) % 7) - 3
}

const WALK_TO_RUN_EASE = new BABYLON.SineEase()
WALK_TO_RUN_EASE.setEasingMode(BABYLON.EasingFunction.EASINGMODE_EASEIN)
const RUN_TO_WALK_EASE = new BABYLON.SineEase()
RUN_TO_WALK_EASE.setEasingMode(BABYLON.EasingFunction.EASINGMODE_EASEOUT)

/**
 * Get the next value of easing the current number to the target number
 * CAMERA_EASE_OUT defines the speed
 */
const easeCamera = (current: number, target: number, easingSpeed = CAMERA_EASE_OUT) => {
  if (target === current) {
    return current
  }

  if (target <= current) {
    // Close, jump straight to target
    if (current - target <= 0.01) {
      return target
    }
    // Target is smaller, divide gap by constant to ease into target value
    return target + (current - target) / easingSpeed
  } else {
    // Target is bigger, multiply by constant
    const candidate = Math.max(current, 0.1) * easingSpeed
    if (candidate >= target) {
      return target
    } else {
      return candidate
    }
  }
}

/**
 * The minimum camera distance for the player's avatar to be displayed to themselves
 */
const MIN_CAMERA_DISTANCE_FOR_SELF_AVATAR = 0.2

export default abstract class Controls implements IControls {
  camera: PlayerCamera = undefined!
  body: PlayerBody = undefined!
  /** unitless direction; inputs write, body.step scales by speed * dt */
  move = BABYLON.Vector3.Zero()
  flying = false
  swimming = false
  cameraDistance = 0
  targetCameraDistance: number = CAMERA_DISTANCE
  reticuleRoot: BABYLON.TransformNode
  reticule: BABYLON.Mesh
  reticuleActive = false
  user: User
  defaultSpeed = WALK
  walkPercent = 100
  runSpeed = RUN
  running = false
  orbitControl: import('./orbit').default | null = null
  movementEnabled = true
  shiftKey = false
  ctrlKey = false
  firstPersonView = true
  autoPerspective = true
  walkRunAnimation: BABYLON.Animatable | null = null
  /** mobile dpad sets this; also used as drive steer while in a vehicle */
  direction: BABYLON.Vector3 = new BABYLON.Vector3()

  congaTarget: Avatar | null = null
  /** Leader's inConga can arrive a few ticks late over multiplayer. */
  private congaSyncGraceUntil = 0
  private congaSawLeaderInConga = false
  /** Track movement of person in front; when still, blend toward arc / group layout. */
  private congaTargetPrevPos: BABYLON.Vector3 | null = null
  private congaGroupBlend = 0
  /** Flying mode before joining conga; restored in stopConga. */
  private congaFlyingRestore: boolean | null = null
  private wasAirborne = false

  // --- ride ---
  vehicleFeature: import('../features/vox-model').Ride | null = null
  private vehicleHoverY = 0
  private vehicleLastDryPos: BABYLON.Vector3 | null = null
  private vehicleLastDryRot: BABYLON.Vector3 | null = null
  private vehicleWasFirstPerson = true
  private vehicleFlyingRestore: boolean | null = null
  private vehicleLastStateAt = 0
  private vehicleNearbyAt = 0
  private vehicleHintEl: HTMLDivElement | null = null
  vehicleNearby: import('../features/vox-model').Ride | null = null
  /** mobile / XR / shared: -1..1 forward, turn and climb while driving */
  vehicleSteer = { forward: 0, turn: 0, climb: 0 }
  /** visitor-only facing nudge when they can't save driveYawOffset */
  private vehicleFacingNudge = 0
  /** working seat offset while seated (local to ride); flushed to driveSeatOffset when editable */
  private vehicleSeatOffset: [number, number, number] = [0, 1.2, 0]
  /** G toggles: drive keys move the seat instead of the car (owners only) */
  private vehicleSeatMode = false
  private vehicleSeatLocal = new BABYLON.Vector3()
  private vehicleSeatWorld = new BABYLON.Vector3()
  /** document-level WASD - Babylon camera keyboard often misses keys while speed is 0 / no canvas focus */
  private driveHeld = new Set<string>()
  private clearDrive = () => this.driveHeld.clear()
  private onDriveKeyDown = (e: KeyboardEvent) => {
    if (!this.vehicleFeature || e.repeat || e.ctrlKey || e.altKey || e.metaKey || (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable=true]')) return
    if (e.code === 'KeyT' || e.code === 'KeyG' || e.code === 'KeyF') {
      // Don't open emotes or toggle flight while adjusting a ride.
      e.stopPropagation()
      if (e.code === 'KeyT') return this.nudgeDriveFacing()
      if (e.code === 'KeyG') return this.toggleSeatMode()
    }
    if (e.code === 'Space' || e.code === 'PageUp' || e.code === 'PageDown') e.preventDefault()
    this.driveHeld.add(e.code)
  }
  private onDriveKeyUp = (e: KeyboardEvent) => {
    this.driveHeld.delete(e.code)
  }

  MAX_PICK_DISTANCE = 20
  xr?: import('./webxr').default
  private xrPicks = new Map<number, BABYLON.AbstractMesh>()
  private targets = new Map<BABYLON.AbstractMesh, Button | Ride>()
  private hovered?: Button
  private pressed?: Button
  private pressId?: number
  private nextHover = 0
  private hoverRay = BABYLON.Ray.Zero()
  audioContext: AudioContext = undefined!
  private cameraZoomed = false
  // [] holds gravity until spawn and the worker lookup finish. null releases it.
  private floorWait: number[] | null = []
  /** seconds left on the F lift */
  private lift = 0

  constructor(
    protected scene: BABYLON.Scene,
    protected canvas: HTMLCanvasElement,
  ) {
    this.user = window.user

    // Add input system specific controls and cameras
    const camera = this.createCamera()
    this.addControls(camera)

    this.camera = camera
    this.scene.activeCamera = camera

    this.body = new PlayerBody()
    try {
      const percent = Number(localStorage.getItem('walkSpeed'))
      if (percent >= 5 && percent <= 100) this.walkPercent = percent
    } catch {}
    this.body.speed = this.walkSpeed
    Object.assign(this.body.position, { x: camera.position.x, y: camera.position.y, z: camera.position.z })
    camera.body = this.body
    camera.place()

    // Enable feature clicking
    this.scene.onPointerObservable.add(this.featureClickHandler.bind(this))
    const blur = this.scene.getEngine().onCanvasBlurObservable.add(this.releaseButton)
    this.canvas.addEventListener('pointercancel', this.releaseButton)
    this.scene.onDisposeObservable.addOnce(() => {
      blur.remove()
      this.canvas.removeEventListener('pointercancel', this.releaseButton)
      document.removeEventListener('keydown', this.onDriveKeyDown, true)
      document.removeEventListener('keyup', this.onDriveKeyUp, true)
      document.removeEventListener('focusin', this.clearDrive)
      window.removeEventListener('blur', this.clearDrive)
      this.setVehicleHint(null)
    })

    document.addEventListener('keydown', this.onDriveKeyDown, true)
    document.addEventListener('keyup', this.onDriveKeyUp, true)
    document.addEventListener('focusin', this.clearDrive)
    window.addEventListener('blur', this.clearDrive)

    const reticule = generateReticule(scene)
    this.reticuleRoot = reticule.root
    this.reticule = reticule.mesh
    this.reticuleRoot.parent = this.camera

    if (isDesktop() && !wantsNoUI()) {
      this.scene.onBeforeRenderObservable.add(() => {
        this.updateReticule()
      })
    }

    this.scene.onBeforeRenderObservable.add(() => {
      const dt = this.scene.getEngine().getDeltaTime() / 1000 || 1 / 60

      if (this.orbitControl) {
        this.move.setAll(0)
        this.camera.cameraDirection.setAll(0)
        this.persona.update(cameraPosition(this.scene), cameraRotation(this.scene), this)
        this.firstOrThirdPersonAdjustment()
        return
      }

      if (this.body.position.y < FALL_RESCUE_Y) {
        this.body.position.y += FALL_RESCUE_LIFT
        this.resetFloor()
      }
      if (this.floorWait?.length && (this.body.hasFloor() || this.floorWait.every((id) => this.grid?.getByID(id)?.floorReady))) this.floorWait = null
      this.body.flying = this.flying
      this.body.gravity = !this.flying && !this.floorWait
      // F lift: 1m over 0.5s, ease-out, straight through blocks so it unsticks you
      if (this.lift > 0) {
        const t0 = 1 - this.lift / 0.5
        this.lift = Math.max(0, this.lift - dt)
        const t1 = 1 - this.lift / 0.5
        this.body.position.y += t1 * (2 - t1) - t0 * (2 - t0)
      }
      // XR moves this same body from the tracked headset pose in XROverlay.tick.
      if (!(this.scene.activeCamera instanceof BABYLON.WebXRCamera)) this.body.step(this.move, dt)
      this.move.setAll(0)
      this.updateConga()
      this.updateVehicle()
      // Remotes place the ride relative to the seat, even when the XR headset moves.
      this.persona.update(this.vehicleFeature ? this.vehicleSeatWorld : cameraPosition(this.scene), cameraRotation(this.scene), this)
      this.swimming = this.persona.isSwimming(SWIM_LEVEL) ?? this.swimming
      this.firstOrThirdPersonAdjustment()
    })

    // Seriously limit pick checking on mouse moves
    this.defaultPointerMovePredicate = this.defaultPointerMovePredicate.bind(this)
    this.scene.pointerMovePredicate = this.defaultPointerMovePredicate
  }

  get persona() {
    return window.persona
  }

  get grid(): Grid | undefined {
    // fixme decoupling
    return window.grid
  }

  get showSelfAvatar(): boolean {
    if (this.scene.activeCamera instanceof BABYLON.WebXRCamera && !wantsGateway()) return false
    return !this.persona.firstPersonView && this.cameraDistance >= MIN_CAMERA_DISTANCE_FOR_SELF_AVATAR
  }

  get connector(): Connector {
    return window.connector
  }

  toggleZoom() {
    const animateFov = (target: number) => {
      const camera = this.scene.activeCamera
      if (!camera) {
        return
      }
      this.cameraZoomed = !this.cameraZoomed
      // CONSTANT is the only loopMode that makes CreateAndStartAnimation run once
      BABYLON.Animation.CreateAndStartAnimation('fov anim', camera, 'fov', 120, 15, camera.fov, target, BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT)
    }

    if (!this.cameraZoomed) {
      this.enterFirstPerson()
      animateFov(0.45)
    } else {
      animateFov(window.fov.value)
    }
  }

  // Ben's reticule pick (1c4cec3) used scene.pick() without pointerMovePredicate, so build-mode
  // picks hit avatar/features instead of voxel colliders. Tools pass useMovePredicate=true;
  // context menu / locked click use unpredicated center ray when no tool is active.
  pickAtView(x?: number, y?: number, useMovePredicate = false, predicateOverride?: (mesh: BABYLON.AbstractMesh) => boolean): BABYLON.PickingInfo | null {
    const cam = this.camera
    if (!cam) return null

    const predicate = predicateOverride ?? (useMovePredicate ? this.scene.pointerMovePredicate : undefined)
    const engine = this.scene.getEngine()
    // scene.pick wants CSS pixels; getRenderWidth is device pixels. Convert via the hardware
    // scaling level (set to 1/dpr) or the reticule center is off by dpr on hi-dpi screens.
    const scaling = engine.getHardwareScalingLevel()
    const px = x ?? (engine.getRenderWidth() * scaling) / 2
    const py = y ?? (engine.getRenderHeight() * scaling) / 2
    const pick = this.scene.pick(px, py, predicate, false, cam)

    return pick ?? null
  }

  // Highlight only: isInteract features (flat planes), no occluders - triangle picking voxel fields per mousemove killed perf
  reticuleHighlightPredicate(mesh: BABYLON.AbstractMesh): boolean {
    if (!mesh.isPickable || !mesh.isVisible || !mesh.isEnabled()) return false
    const f = (mesh as MeshExtended).feature ?? (mesh.parent as MeshExtended | null)?.feature
    return !!f?.isInteract
  }

  pickAtReticule() {
    return this.pickAtView(undefined, undefined, !!window.ui?.activeTool)
  }

  pickForPointer(pickInfo?: BABYLON.PickingInfo | null) {
    if (hasPointerLock()) {
      return this.pickAtView(undefined, undefined, true)
    }
    if (!this.firstPersonView) {
      return this.pickAtView(this.scene.pointerX, this.scene.pointerY, true) ?? pickInfo ?? null
    }
    return pickInfo ?? null
  }

  private canClick(pickInfo?: BABYLON.PickingInfo | null) {
    if (!pickInfo || window.ui?.activeTool || (window.ui?.visible && !(this.scene.activeCamera instanceof BABYLON.WebXRCamera))) return false
    const distance = pickInfo.distance || Infinity
    const parcel = (pickInfo.pickedMesh as MeshExtended | undefined)?.feature?.parcel
    return distance <= this.MAX_PICK_DISTANCE || !!parcel?.canEdit
  }

  lockedLeftClick(pickInfo?: BABYLON.PickingInfo | null) {
    if (!pickInfo || !this.canClick(pickInfo)) return
    const handler = (pickInfo.pickedMesh as MeshExtended | undefined)?.cvOnLeftClick
    if (handler) handler(pickInfo)
  }

  trackHover(target: Button | Ride) {
    const mesh = target.mesh!
    this.targets.set(mesh, target)
    mesh.onDisposeObservable.addOnce(() => {
      this.targets.delete(mesh)
      if (this.hovered === target) this.hovered = undefined
      if (this.pressed === target) this.pressed = undefined
    })
  }

  private buttonAt(pick?: BABYLON.PickingInfo | null) {
    const target = pick?.pickedMesh && this.targets.get(pick.pickedMesh)
    if (target?.type === 'button' && this.canClick(pick)) return target
  }

  rideAt(pick?: BABYLON.PickingInfo | null) {
    const ride = pick?.pickedMesh && this.targets.get(pick.pickedMesh)
    if (ride?.type !== 'ride' || ride.driverUuid || ride.disposed || this.orbitControl) return
    const box = ride.boundingBox
    if (box && BABYLON.BoundingBox.IntersectsSphere(box.minimumWorld, box.maximumWorld, this.persona.position, RIDE_REACH)) return ride
  }

  hoverPick(locked: boolean) {
    if (this.orbitControl || window.ui?.activeTool || isFastviewBlocking() || (!locked && !this.canvas.matches(':hover'))) return
    const x = locked ? undefined : this.scene.pointerX
    const y = locked ? undefined : this.scene.pointerY
    if (locked) this.camera.getForwardRayToRef(this.hoverRay)
    else this.scene.createPickingRayToRef(x!, y!, null, this.hoverRay, this.camera)
    // Only pick the whole scene for occlusion when the ray could hit a target.
    for (const mesh of this.targets.keys()) {
      const box = mesh.getBoundingInfo().boundingBox
      if (this.hoverRay.intersectsBoxMinMax(box.minimumWorld, box.maximumWorld)) return this.pickAtView(x, y)
    }
  }

  private releaseButton = () => {
    if (!this.pressed) return
    this.pressed.feedback(this.pressed === this.hovered, false)
    this.pressed = undefined
  }

  featureClickHandler(eventData: BABYLON.PointerInfo) {
    const event = eventData.event as PointerEvent
    if (eventData.type === BABYLON.PointerEventTypes.POINTERUP && event.pointerId === this.pressId) this.releaseButton()
    if (this.orbitControl) return
    if (event.pointerType === 'xr') {
      const mesh = eventData.pickInfo?.pickedMesh
      if (eventData.type === BABYLON.PointerEventTypes.POINTERDOWN && event.button === 0) {
        if (mesh) this.xrPicks.set(event.pointerId, mesh)
        else this.xrPicks.delete(event.pointerId)
      } else if (eventData.type === BABYLON.PointerEventTypes.POINTERUP) {
        const pressed = this.xrPicks.get(event.pointerId)
        this.xrPicks.delete(event.pointerId)
        // Babylon sends another release when teleport aiming detaches selection.
        if (pressed && pressed === mesh) this.lockedLeftClick(eventData.pickInfo)
      }
      return
    }
    if (this.targets.size && event.button === 0 && eventData.type === BABYLON.PointerEventTypes.POINTERDOWN && !event.shiftKey && !isFastviewBlocking()) {
      const button = this.buttonAt(hasPointerLock() ? this.pickAtReticule() : eventData.pickInfo)
      if (button && !this.pressed) {
        this.pressed = button
        this.pressId = event.pointerId
        button.feedback(true, true)
      }
    }
    if (event.button !== 0 || eventData.type !== BABYLON.PointerEventTypes.POINTERPICK) return
    if (event.pointerType !== 'touch' && isDesktop() && (hasPointerLock() || event.shiftKey || !this.buttonAt(eventData.pickInfo))) return
    this.lockedLeftClick(eventData.pickInfo)
  }

  handleContextClick(pickInfo?: BABYLON.PickingInfo | null) {
    if (!pickInfo) return

    const picked = featureFromPick(pickInfo)
    if (picked?.onContextClick()) return

    if (pickInfo.pickedMesh && pickInfo.pickedMesh.metadata?.avatar instanceof Avatar) {
      const avatar: Avatar = pickInfo.pickedMesh.metadata.avatar
      avatar.onContextClick()
      return
    }

    if (pickInfo.pickedPoint && this.grid) {
      // can't easily get the parcel for a given mesh so instead we look up parcel nearest to click
      // fallback to currentParcel if no nearby parcels (used for spaces and when editing before fully loaded)
      const parcel = this.grid.getNearest(6, pickInfo.pickedPoint)[0] || this.grid.currentOrNearestParcel()
      if (parcel && parcel.onContextClick()) return
    }
  }

  firstOrThirdPersonAdjustment() {
    if (this.firstPersonView) {
      this.cameraDistance = easeCamera(this.cameraDistance, 0)
      if (this.cameraDistance <= 0) this.persona.firstPersonView = true
    } else {
      this.cameraDistance = easeCamera(this.cameraDistance, this.targetCameraDistance)
    }
    this.camera.distance = this.cameraDistance
    this.camera.place()
    this.showSelfAvatar ? this.persona.avatar?.show() : this.persona.avatar?.hide()
  }

  abstract createCamera(): PlayerCamera

  abstract addControls(camera: PlayerCamera): void

  get walkSpeed() {
    return this.defaultSpeed * (this.walkPercent / 100)
  }

  setSpeed(percent: number) {
    this.walkPercent = percent
    if (!this.running && this.movementEnabled) {
      this.walkRunAnimation?.stop()
      this.body.speed = this.walkSpeed
    }
    try {
      localStorage.setItem('walkSpeed', String(percent))
    } catch {}
  }

  enableMovement() {
    this.body.speed = this.running ? this.runSpeed : this.walkSpeed
    this.movementEnabled = true
  }

  disableMovement() {
    this.body.speed = 0
    this.movementEnabled = false
  }

  toggleRun() {
    if (this.running) {
      this.walk()
    } else {
      this.run()
    }
  }

  run() {
    this.running = true

    if (this.movementEnabled) {
      const fps = 60
      const duration = 10
      this.walkRunAnimation?.stop()
      this.walkRunAnimation = BABYLON.Animation.CreateAndStartAnimation('walk-to-run', this.body, 'speed', fps, duration, this.body.speed, this.runSpeed, undefined, WALK_TO_RUN_EASE, undefined, this.scene)
      this.walkRunAnimation!.loopAnimation = false
    }
  }

  walk() {
    this.running = false

    if (this.movementEnabled) {
      const fps = 60
      const duration = 13
      const target = this.walkSpeed
      this.walkRunAnimation?.stop()
      this.walkRunAnimation = BABYLON.Animation.CreateAndStartAnimation('walk-to-run', this.body, 'speed', fps, duration, this.body.speed, target, undefined, WALK_TO_RUN_EASE, undefined, this.scene)
      this.walkRunAnimation!.loopAnimation = false
    }
  }

  setActiveReticule(active = false) {
    this.reticuleActive = active
  }

  private updateReticule() {
    const locked = hasPointerLock()
    this.reticule.visibility = this.firstPersonView && locked ? 1 : 0
    ;(this.reticule.material as BABYLON.StandardMaterial).emissiveColor.setAll(this.reticuleActive ? 0 : 1)
    if ((!this.targets.size && !this.vehicleHintEl) || performance.now() < this.nextHover) return
    this.nextHover = performance.now() + 60
    const pick = this.hoverPick(locked)
    if (!this.vehicleFeature) this.setVehicleHint(this.rideAt(pick) ? 'E drive' : null)
    const button = this.buttonAt(pick)
    if (button === this.hovered) return
    this.hovered?.feedback(false, this.hovered === this.pressed)
    this.hovered = button
    button?.feedback(true, button === this.pressed)
  }

  setFlying(value: boolean) {
    this.flying = value
    document.body.classList.toggle('flying', value)
  }

  toggleFlying() {
    // spawn floor hold looks like flying, so F from a hover drops you
    this.setFlying(!this.flying && !this.floorWait)
    // F always wins: drop the floor hold so gravity kicks in the same frame
    this.floorWait = null
    this.body.resetMotion()
    this.lift = this.flying ? 0.5 : 0
  }

  // called on spawn and teleport: hold gravity until the parcels here have colliders
  async resetFloor() {
    this.body.resetMotion(true)
    if (!this.grid) return
    if (this.grid.currentW > 0) {
      this.floorWait = null
      return
    }
    const wait: number[] = []
    this.floorWait = wait
    if (!this.grid.isWorkerRunning) return
    const p = this.body.position
    const ids = await this.grid.queryParcelsAtPosition(new BABYLON.Vector3(p.x, p.y, p.z)).catch(() => [])
    // F or another teleport may have dropped this hold.
    if (this.floorWait === wait) this.floorWait = ids.length ? ids : null
  }

  setNoclip(on: boolean) {
    this.body.noclip = on
  }

  togglePerspective() {
    this.autoPerspective = false
    if (this.firstPersonView) {
      this.enterThirdPerson(ISO_DISTANCE)
    } else {
      this.enterFirstPerson()
    }
  }

  enterThirdPerson(startingDistance = CAMERA_DISTANCE) {
    if (!this.firstPersonView) {
      return false
    }
    if (!this.persona) {
      return false
    }
    if (this.cameraZoomed) {
      this.toggleZoom()
    }
    this.cameraDistance = 0
    this.targetCameraDistance = startingDistance
    this.persona.firstPersonView = false
    this.firstPersonView = false
    this.camera.orbit = true
    this.camera.orbitHeight = 0
    document.body.classList.add('zoomed')
    return true
  }

  enterFirstPerson() {
    if (this.firstPersonView) {
      return false
    }
    if (this.cameraZoomed) {
      this.toggleZoom()
    }
    this.firstPersonView = true
    document.body.classList.remove('zoomed')
    this.camera.orbit = false
    this.camera.orbitHeight = 0
    this.camera.autoRotate = false
    this.camera.rotation.x = 0
    return true
  }

  startConga(target: Avatar) {
    if (target.isDisposed()) return
    this.canvas.focus() // joining via a chat link leaves focus on the <a>; canvas needs focus or WASD/Escape can't leave the line
    this.congaTarget = target
    this.congaSyncGraceUntil = Date.now() + 2500
    this.congaSawLeaderInConga = false
    this.congaTargetPrevPos = null
    this.congaGroupBlend = 0
    this.congaFlyingRestore = this.flying
    this.connector.bumpCongaFollowUi()
    if (this.firstPersonView) this.enterThirdPerson()
  }

  stopConga() {
    const restoreFly = this.congaFlyingRestore
    this.congaTarget = null
    this.congaSyncGraceUntil = 0
    this.congaSawLeaderInConga = false
    this.congaTargetPrevPos = null
    this.congaGroupBlend = 0
    this.congaFlyingRestore = null
    if (restoreFly !== null) {
      this.setFlying(restoreFly)
    }
    // Must clear; leaving via keys only called stopConga() and left inConga true (looked like "leading" with no target).
    this.connector.clearCongaLeaderStartedBanner()
    this.connector.inConga = false
    this.connector.beginCongaJoinHintSuppressionAfterLeave()
  }

  /** The avatar who started this line (head of the chain), for UI. Null when leading or not in a line. */
  get congaLeaderAvatar(): Avatar | null {
    return this.congaTarget ? this.resolveCongaLeaderAvatar(this.congaTarget) : null
  }

  /** Walk toward conga head using each avatar's congaFollowsUuid (who they follow). Old clients omit it; then `first` is used. */
  private resolveCongaLeaderAvatar(first: Avatar): Avatar {
    let L: Avatar = first
    const seen = new Set<string>()
    for (let i = 0; i < 24; i++) {
      const fid = L.congaFollowsUuid
      if (!fid) return L
      if (seen.has(L.uuid)) return first
      seen.add(L.uuid)
      const next = this.connector.findAvatar(fid) as Avatar | null
      if (!next?.inConga) return L
      L = next
    }
    return L
  }

  private updateConga() {
    const target = this.congaTarget
    if (!target || !target.hasPosition || target.isDisposed()) {
      if (this.congaTarget) this.stopConga()
      return
    }

    if (!target.inConga) {
      if (this.congaSawLeaderInConga) {
        this.stopConga()
        return
      }
      if (Date.now() >= this.congaSyncGraceUntil) {
        this.stopConga()
        return
      }
    } else {
      this.congaSawLeaderInConga = true
    }

    const leaderAv = this.resolveCongaLeaderAvatar(target)
    const leaderFlying = leaderAv.getTransform().animation === Animations.Floating
    if (leaderFlying !== this.flying) {
      this.setFlying(leaderFlying)
    }

    // match leader's facing direction
    this.camera.rotation.y = target.orientation.y

    const forward = new BABYLON.Vector3(Math.sin(target.orientation.y), 0, Math.cos(target.orientation.y))
    let right = BABYLON.Vector3.Cross(BABYLON.Vector3.Up(), forward)
    if (right.lengthSquared() < 1e-10) {
      right = new BABYLON.Vector3(1, 0, 0)
    } else {
      right.normalize()
    }

    const bp = new BABYLON.Vector3(this.body.position.x, this.body.position.y, this.body.position.z)
    const dir = target.position.subtract(bp)
    dir.y = 0
    const gapHz = dir.length()
    const gap3 = BABYLON.Vector3.Distance(target.position, bp)
    if (leaderFlying ? gap3 > 30 : gapHz > 30) {
      const tp = target.position.subtract(forward.scale(CONGA_FOLLOW_DISTANCE))
      if (!leaderFlying) {
        tp.y = this.body.position.y
      }
      this.persona.teleportNoHistory({ position: tp })
      return
    }

    const deltaTime = Math.min(this.scene.getEngine().getDeltaTime() / 1000, 0.1)

    const prev = this.congaTargetPrevPos
    if (prev) {
      const targetMoved = BABYLON.Vector3.Distance(target.position, prev) > 0.022
      if (targetMoved) {
        this.congaGroupBlend = Math.max(0, this.congaGroupBlend - deltaTime * 4)
      } else {
        this.congaGroupBlend = Math.min(1, this.congaGroupBlend + deltaTime * 1.75)
      }
    }
    this.congaTargetPrevPos = target.position.clone()

    const g = this.congaGroupBlend
    const backDist = CONGA_FOLLOW_DISTANCE + CONGA_STOPPED_EXTRA_BACK * g
    const lateral = congaLateralSlot(this.connector.persona.uuid) * CONGA_LATERAL_PER_SLOT * g
    const desired = target.position.subtract(forward.scale(backDist)).add(right.scale(lateral))
    if (!leaderFlying) {
      desired.y = this.body.position.y
    }

    let pull = desired.subtract(bp)
    if (!leaderFlying) {
      pull.y = 0
    }
    const pullLen = pull.length()
    if (pullLen < 0.015) return

    pull.normalize()
    const step = Math.min(1, deltaTime * (3 + pullLen * 1.8))
    pull.scaleInPlace(Math.min(pullLen, pullLen * step))
    this.body.position.x += pull.x
    this.body.position.y += pull.y
    this.body.position.z += pull.z
  }

  getCoords() {
    const xr = this.scene.activeCamera instanceof BABYLON.WebXRCamera
    const position = this.persona.position.clone()
    // A seated headset can be a metre lower than the body used for landing.
    if (xr) position.y = this.body.position.y
    if (position.y < MIN_COORD_Y) return ''
    return encodeCoords({ position, rotation: xr ? cameraRotation(this.scene) : this.camera.rotation }, xr)
  }

  /**
   * BabylonJS predicate for deciding what can be picked by mouse-move events.
   * Default implementation allows only sliders.
   * This can be overridden, e.g. in tools/voxel.ts and tools/feature.ts
   */
  defaultPointerMovePredicate(mesh: BABYLON.AbstractMesh): boolean {
    const inXR = this.scene.activeCamera instanceof BABYLON.WebXRCamera
    // CV custom additional check
    return (
      (inXR || !!mesh.metadata?.captureMoveEvents) &&
      // Default checks that Bablyon performs
      mesh.isPickable &&
      mesh.isVisible &&
      (!inXR || !this.xr || this.xr.canPick(mesh)) &&
      mesh.isReady() &&
      mesh.isEnabled() &&
      (inXR || mesh.enablePointerMoveEvents || this.scene.constantlyUpdateMeshUnderPointer || mesh._getActionManagerForTrigger() != null) &&
      (!this.scene.cameraToUseForPointers || (this.scene.cameraToUseForPointers.layerMask & mesh.layerMask) !== 0)
    )
  }

  // --- ride ---

  findNearbyDriveable(): import('../features/vox-model').Ride | null {
    const grid = this.grid
    if (!grid) return null
    const me = this.persona.position
    let best: import('../features/vox-model').Ride | null = null
    let bestD = Infinity
    // distance to the mesh surface (not the pivot) - rides are often wider than 4m
    const reachSq = RIDE_REACH * RIDE_REACH
    const parcels = this.grid.parcels
    if (!parcels) return null
    for (const parcel of parcels.values()) {
      for (const f of parcel.featuresList || []) {
        if (f?.type !== 'ride') continue
        const m = f as import('../features/vox-model').Ride
        if (m.driverUuid || m.disposed || !m.mesh?.isEnabled()) continue
        const bb = m.boundingBox
        let d: number
        if (bb) {
          const closest = BABYLON.Vector3.Clamp(me, bb.minimumWorld, bb.maximumWorld)
          d = BABYLON.Vector3.DistanceSquared(me, closest)
        } else {
          const p = m.absolutePosition
          if (!p) continue
          d = BABYLON.Vector3.DistanceSquared(me, p)
        }
        if (d < reachSq && d < bestD) {
          bestD = d
          best = m
        }
      }
    }
    return best
  }

  jump() {
    if (this.vehicleFeature) return
    this.body.jump()
    if (!this.flying) this.persona.audio?.playSound('avatar.jump')
  }

  tryEnterVehicle() {
    if (this.vehicleFeature) {
      this.stopVehicle()
      return
    }
    const car = this.findNearbyDriveable()
    if (car) this.enterVehicle(car)
  }

  /** enter a specific ride (E key path and the floating Drive button both land here) */
  enterVehicle(car: import('../features/vox-model').Ride) {
    if (this.vehicleFeature || car.disposed || !car.mesh?.isEnabled()) return
    if (this.congaTarget) this.stopConga()
    if (car.driverUuid && car.driverUuid !== this.persona.uuid) return
    if (!car.claimDriver(this.persona.uuid)) return
    this.vehicleFeature = car
    this.vehicleLastStateAt = Date.now()
    this.vehicleHoverY = car.mesh?.position.y ?? 0
    this.vehicleLastDryPos = car.mesh?.position.clone() ?? null
    this.vehicleLastDryRot = car.mesh?.rotation.clone() ?? null
    this.vehicleWasFirstPerson = this.firstPersonView
    this.vehicleFlyingRestore = this.flying
    this.vehicleSeatOffset = this.readDriveSeatOffset(car)
    this.vehicleSeatMode = false
    this.body.resetMotion()
    this.setNoclip(true)
    this.disableMovement()
    if (car.mesh?.rotationQuaternion) car.mesh.rotationQuaternion = null
    this.persona.audio?.footsteps.reset()
    this.persona.animation = Animations.Sitting
    this.vehicleFacingNudge = 0
    // start in chase cam so you can see the car; C still toggles first/third while driving
    // XR: stay first person - chase cam would park your own avatar mesh on the headset
    if (this.firstPersonView && !wantsXR()) this.enterThirdPerson(5)
    this.camera.rotation.y = this.driveFacingYaw(car)
    this.setVehicleHint(this.driveHint(car))
    this.refreshMobileDriveChrome?.()
  }

  private driveHint(car: import('../features/vox-model').Ride): string {
    const fly = car.isFlyable ? ' · Space/V climb' : ''
    const seat = car.parcel.canEdit ? ' · G seat' : ''
    return `T turn facing · C camera · E exit${fly}${seat}`
  }

  /** G while seated (owners): drive keys move the seat; G again saves and goes back to driving */
  toggleSeatMode() {
    const car = this.vehicleFeature
    if (!car?.parcel.canEdit) return
    this.vehicleSeatMode = !this.vehicleSeatMode
    if (this.vehicleSeatMode) {
      this.setVehicleHint('adjust seat: WASD move · R/F up/down · G save')
    } else {
      this.flushDriveSeatOffset()
      this.setVehicleHint('seat saved')
    }
  }

  private readDriveSeatOffset(car: import('../features/vox-model').Ride): [number, number, number] {
    const o = (car.description as { driveSeatOffset?: number[] }).driveSeatOffset
    if (Array.isArray(o) && o.length >= 3) {
      return [Number(o[0]) || 0, Number(o[1]) || 0, Number(o[2]) || 0]
    }
    return [0, 1.2, 0]
  }

  private flushDriveSeatOffset() {
    const car = this.vehicleFeature
    if (!car?.parcel.canEdit) return
    const o = this.vehicleSeatOffset
    const saved = this.readDriveSeatOffset(car)
    if (o.every((v, i) => v === saved[i])) return
    car.set({ driveSeatOffset: [o[0], o[1], o[2]] } as any)
  }

  /** While seated: nudge which way is "forward" (W + look). Saves on the ride if you can edit. */
  nudgeDriveFacing(delta = Math.PI / 2) {
    const car = this.vehicleFeature
    if (!car) return
    if (car.parcel.canEdit) {
      const cur = Number((car.description as { driveYawOffset?: number }).driveYawOffset) || 0
      const twoPi = Math.PI * 2
      const next = (((cur + delta) % twoPi) + twoPi) % twoPi
      car.set({ driveYawOffset: next } as any)
      this.vehicleFacingNudge = 0
    } else {
      this.vehicleFacingNudge += delta
    }
    this.camera.rotation.y += delta
    this.setVehicleHint('facing turned 90')
  }

  /** yaw the seated avatar / W should use; null if not driving */
  getVehicleDriveYaw(): number | null {
    if (!this.vehicleFeature) return null
    return this.driveFacingYaw(this.vehicleFeature)
  }

  private driveFacingYaw(car: import('../features/vox-model').Ride): number {
    // default +PI = vox local -Z; driveYawOffset / nudge for seated adjustments
    const saved = Number((car.description as { driveYawOffset?: number }).driveYawOffset) || 0
    return (car.mesh?.rotation.y ?? 0) + Math.PI + saved + this.vehicleFacingNudge
  }

  stopVehicle() {
    const car = this.vehicleFeature
    if (!car) return
    const ours = !car.disposed && car.driverUuid === this.persona.uuid
    if (ours && this.vehicleSeatMode) this.flushDriveSeatOffset()
    this.setVehicleHint(null)
    this.vehicleFeature = null
    this.vehicleSeatMode = false
    this.vehicleSteer.forward = 0
    this.vehicleSteer.turn = 0
    this.vehicleSteer.climb = 0
    this.driveHeld.clear()
    this.vehicleFacingNudge = 0
    if (ours) {
      try {
        car.releaseDriver(this.persona.uuid)
      } catch {}
    }
    this.setNoclip(false)
    this.enableMovement()
    if (this.vehicleFlyingRestore !== null) {
      this.setFlying(this.vehicleFlyingRestore)
      this.vehicleFlyingRestore = null
    }
    if (this.vehicleWasFirstPerson) this.enterFirstPerson()
    else if (this.firstPersonView) this.enterThirdPerson(this.targetCameraDistance)
    this.refreshMobileDriveChrome?.()
  }

  /** optional hook for mobile Drive/Exit button labels */
  refreshMobileDriveChrome?(): void

  getVehicleAvatarPayload(): {
    featureUuid: string
    homeParcelId: number
    voxUrl: string
    scale: [number, number, number]
    yaw: number
    seat: [number, number, number]
  } | null {
    const car = this.vehicleFeature
    if (!car?.mesh) return null
    // live mesh.scaling matches what the driver sees (includes cubescale / nudge tweaks)
    const s = car.mesh.scaling
    const clamp = (n: number) => {
      const v = Math.abs(Number(n))
      if (!Number.isFinite(v) || v < 1e-4) return 1
      return Math.min(64, v)
    }
    return {
      featureUuid: car.uuid,
      homeParcelId: typeof car.parcel.id === 'number' ? car.parcel.id : 0,
      voxUrl: String(car.description.url || ''),
      scale: [clamp(s.x), clamp(s.y), clamp(s.z)],
      yaw: car.mesh.rotation.y,
      seat: [this.vehicleSeatOffset[0], this.vehicleSeatOffset[1], this.vehicleSeatOffset[2]],
    }
  }

  private setVehicleHint(text: string | null) {
    if (!text) {
      this.vehicleHintEl?.remove()
      this.vehicleHintEl = null
      return
    }
    if (!this.vehicleHintEl) {
      const el = document.createElement('div')
      el.className = 'vehicle-drive-hint'
      // same look as the mute hint so it reads over any scene
      el.style.cssText =
        'position:fixed;left:50%;bottom:5rem;transform:translateX(-50%);z-index:40;pointer-events:none;padding:4px 8px;background:rgba(13,13,13,0.85);color:#f5f5f0;font-family:"Source Code Pro",monospace;font-size:12px;white-space:nowrap;'
      document.body.appendChild(el)
      this.vehicleHintEl = el
    }
    if (this.vehicleHintEl.textContent !== text) this.vehicleHintEl.textContent = text
  }

  private updateVehicle() {
    if (!this.vehicleFeature) {
      if (!this.refreshMobileDriveChrome) return
      const now = Date.now()
      if (now - this.vehicleNearbyAt > 250) {
        this.vehicleNearbyAt = now
        this.vehicleNearby = this.findNearbyDriveable()
        this.refreshMobileDriveChrome()
      }
      return
    }

    const car = this.vehicleFeature
    if (!car.mesh || car.disposed || car.driverUuid !== this.persona.uuid) return this.stopVehicle()

    const dt = Math.min(0.05, this.scene.getEngine().getDeltaTime() / 1000)
    let { forward, turn } = this.vehicleSteer
    const keys = this.driveHeld
    if (keys.has('KeyW') || keys.has('ArrowUp')) forward = 1
    if (keys.has('KeyS') || keys.has('ArrowDown')) forward = -1
    if (keys.has('KeyA') || keys.has('ArrowLeft')) turn = -1
    if (keys.has('KeyD') || keys.has('ArrowRight')) turn = 1
    if (Math.abs(this.direction.x) > 0.05 || Math.abs(this.direction.z) > 0.05) {
      forward = this.direction.z
      turn = this.direction.x
    }
    const speed = this.running ? 8 : 4
    const turnSpeed = 1.6

    if (this.vehicleSeatMode && car.parcel.canEdit) {
      // seat mode: car parks, drive keys slide the seat (local to car; -z is the nose)
      const step = 1.5 * dt
      if (Math.abs(forward) > 0.01) this.vehicleSeatOffset[2] -= forward * step
      if (Math.abs(turn) > 0.01) this.vehicleSeatOffset[0] += turn * step
      if (keys.has('KeyR')) this.vehicleSeatOffset[1] += step
      if (keys.has('KeyF')) this.vehicleSeatOffset[1] -= step
    } else {
      // they know how to drive now - drop the teaching text
      if (this.vehicleHintEl && (Math.abs(forward) > 0.01 || Math.abs(turn) > 0.01)) this.setVehicleHint(null)
      if (Math.abs(turn) > 0.01) {
        const delta = turn * turnSpeed * dt
        // spin about the model's center, not the mesh origin (vox pivot isn't centered)
        const center = car.mesh.getBoundingInfo().boundingBox.centerWorld
        const px = car.mesh.absolutePosition.x - center.x
        const pz = car.mesh.absolutePosition.z - center.z
        const cos = Math.cos(delta)
        const sin = Math.sin(delta)
        car.mesh.position.x += px * cos + pz * sin - px
        car.mesh.position.z += pz * cos - px * sin - pz
        car.mesh.rotation.y += delta
      }
      if (Math.abs(forward) > 0.01) {
        const facing = this.driveFacingYaw(car)
        car.mesh.position.x += Math.sin(facing) * forward * speed * dt
        car.mesh.position.z += Math.cos(facing) * forward * speed * dt
      }
      // hovercraft: Space/PageUp climb, V/PageDown dive
      if (car.isFlyable) {
        let climb = this.vehicleSteer.climb
        if (keys.has('Space') || keys.has('PageUp')) climb = 1
        if (keys.has('KeyV') || keys.has('PageDown')) climb = -1
        if (climb) this.vehicleHoverY += climb * speed * dt
        // soft floor - water rescue still snaps if you go under
        if (this.vehicleHoverY < SWIM_LEVEL + 0.5) this.vehicleHoverY = SWIM_LEVEL + 0.5
      }
    }
    car.mesh.position.y = this.vehicleHoverY
    car.mesh.computeWorldMatrix(true)

    // water rescue: swim level
    const worldY = car.absolutePosition?.y ?? car.mesh.position.y
    if (worldY < SWIM_LEVEL) {
      if (this.vehicleLastDryPos && this.vehicleLastDryRot) {
        car.mesh.position.copyFrom(this.vehicleLastDryPos)
        car.mesh.rotation.copyFrom(this.vehicleLastDryRot)
        this.vehicleHoverY = this.vehicleLastDryPos.y
        car.mesh.computeWorldMatrix(true)
        car.broadcastDriveState()
      } else {
        car.recallToPark()
        this.stopVehicle()
        return
      }
    } else {
      this.vehicleLastDryPos?.copyFrom(car.mesh.position)
      this.vehicleLastDryRot?.copyFrom(car.mesh.rotation)
    }

    // seat: put camera on driveSeatOffset (local to mesh) so sendAvatar rides with the car
    if (car.mesh) {
      const [ox, oy, oz] = this.vehicleSeatOffset
      this.vehicleSeatLocal.copyFromFloats(ox, oy, oz)
      // The importer scales voxel coordinates in the pivot. Seat offsets are already in metres.
      if (car.mesh.isUsingPivotMatrix()) this.vehicleSeatLocal.scaleInPlace(1 / VOX_SCALE)
      BABYLON.Vector3.TransformCoordinatesToRef(this.vehicleSeatLocal, car.mesh.getWorldMatrix(), this.vehicleSeatWorld)
      this.body.position.x = this.vehicleSeatWorld.x
      this.body.position.y = this.vehicleSeatWorld.y
      this.body.position.z = this.vehicleSeatWorld.z
      // mouse owns look (pitch + yaw); car facing is separate via getVehicleDriveYaw
    }

    const now = Date.now()
    // Avatar packets carry motion. The parcel only needs a heartbeat before the 15s timeout.
    if (now - this.vehicleLastStateAt >= 3000) {
      this.vehicleLastStateAt = now
      car.broadcastDriveState()
    }
  }
}

function generateReticule(scene: BABYLON.Scene) {
  const w = 128
  const utilLayer = new BABYLON.UtilityLayerRenderer(scene)
  const utilScene = utilLayer.utilityLayerScene
  const texture = new BABYLON.DynamicTexture('reticule', w, scene, false)
  texture.hasAlpha = true

  const ctx = <CanvasRenderingContext2D>texture.getContext()
  const radius = w * 0.2
  const centerX = w * 0.5
  const centerY = w * 0.5

  ctx.beginPath()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'
  ctx.lineWidth = 4
  for (let i = 0; i <= 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 2
    const x = centerX + radius * Math.cos(angle)
    const y = centerY + radius * Math.sin(angle)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
  texture.update()

  const root = new BABYLON.TransformNode('reticule', utilScene)
  root.position.set(0, 0, 0.2)

  const material = new BABYLON.StandardMaterial('reticule', utilScene)
  material.opacityTexture = texture
  material.emissiveColor.setAll(1)
  material.disableLighting = true
  material.disableDepthWrite = true

  const mesh = BABYLON.MeshBuilder.CreatePlane('reticule', { size: 0.02 }, utilScene)
  mesh.material = material
  mesh.parent = root
  mesh.isPickable = false
  mesh.visibility = 0

  return { root, mesh }
}

export function featureFromPick(pickInfo?: BABYLON.PickingInfo | null): Feature | null {
  const mesh = pickInfo?.pickedMesh as MeshExtended | null
  if (!mesh) return null
  if (mesh.feature) return mesh.feature
  const parent = mesh.parent as MeshExtended | null
  if (parent?.feature) return parent.feature
  return null
}
