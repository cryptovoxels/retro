import Controls from './controls'
import RAPIER from '@dimforge/rapier3d-compat'
import { physics, PLAYER_QUERY } from '../physics/world'
import { OCEAN_HEIGHT_OFFSET } from '../constants'
import XRBuild from './xr-build'
import XRFrames from './xr-frames'
import WompStick from './womp-stick'
import XRPanel, { XRCard } from './xr-panel'
import { postWomp, WompType } from '../ui/take-womp'
import type { PendingWomp } from '../store'
import { app } from '../../web/src/state'
import { defaultColors } from '../../common/content/blocks'
import { CAMERA_HEIGHT } from '../../common/helpers/utils'
import Snackbar from '../../web/src/components/snackbar'
import { PanelType } from '../../web/src/components/panel'
import { EYE } from './utils/player-body'
import { xrHeight } from '../utils/camera'
import { isOculusQuest, wantsGateway } from '../../common/helpers/detector'
import { getWorldTerrain, worldSceneEvents, worldSceneLoaded } from '../init/world-scene'

const MOVE_SPEED = 3.5
const STICK_DEADZONE = 0.15
const TURN_SPEED = Math.PI / 2
const SITTING_EYE = 1.1 // head above the seat point while driving
const RIDE_SCAN_RANGE = 25 // rides inside this become teleport targets
const waterMesh = (mesh: BABYLON.AbstractMesh) => mesh.name.startsWith('ocean_i_') || mesh.name.startsWith('ocean_clipped_')

type Ride = import('../features/vox-model').Ride

export default class XROverlay {
  webXR: BABYLON.WebXRDefaultExperience | null = null
  xrTeleportation: BABYLON.WebXRMotionControllerTeleportation | null = null
  teleportableMeshes: Set<BABYLON.AbstractMesh> = new Set()
  scene: BABYLON.Scene
  canvas: HTMLCanvasElement
  controls: Controls
  private starting = false
  private entered = false
  private slowWalk = true
  private walkHintUntil = 0
  private angles = BABYLON.Vector3.Zero()
  /** left thumbstick, raw -1..1 */
  private stick = { x: 0, y: 0 }
  private turnRate = 0
  private turn = BABYLON.Quaternion.Identity()
  private panel?: XRPanel
  private pickTime = -1
  private rays: BABYLON.Ray[] = []
  private arc?: BABYLON.LinesMesh
  private segment = BABYLON.Vector3.Zero()
  private wallRay = new RAPIER.Ray(BABYLON.Vector3.Zero(), this.segment)
  private waterRay = new BABYLON.Ray(BABYLON.Vector3.Zero(), BABYLON.Vector3.Down(), 2)
  frames?: XRFrames
  womp?: WompStick
  private posting = false
  private flyUp = false
  private flyDown = false
  /** floors may not be meshed when we enter XR - retry the height snap until the ray hits */
  private floorSnapPending = false
  private wasDriving = false
  private seatPosition = BABYLON.Vector3.Zero()
  /** nearby rides that are teleport targets - land on one and you're driving */
  private rideMeshes = new Map<BABYLON.AbstractMesh, Ride>()
  private rideScanAt = 0
  /** ride glowing under the teleport arc */
  private highlighted: BABYLON.AbstractMesh | null = null
  private highlightAt = 0
  private highlightColor = BABYLON.Color3.Green()
  private hintMesh: BABYLON.Mesh | null = null
  private hintTexture: BABYLON.DynamicTexture | null = null
  private hintText = ''
  private build?: XRBuild
  private buildHint = ''
  private buildUntil = 0
  private visited = new Set<number>()
  private wompStops = new Set<number>()
  private landing?: { id: number; tab: 'mop' | 'roller'; left: BABYLON.WebXRInputSource; until: number }

  constructor(scene: BABYLON.Scene, canvas: HTMLCanvasElement, controls: Controls) {
    this.scene = scene
    this.canvas = canvas
    this.controls = controls
    controls.xr = this
    try {
      this.slowWalk = localStorage.getItem('xrWalkSpeed') !== 'fast'
    } catch {}
  }

  get helper() {
    return this.webXR!.baseExperience
  }

  attachWorldScene() {
    worldSceneEvents.addEventListener('parcel-collider-added', (e) => {
      this.addTeleportMesh(e.detail)
      if (this.entered && this.floorSnapPending) this.floorSnapPending = !this.resetXRFloorHeight(this.helper.camera.position)
    })
    worldSceneEvents.addEventListener('parcel-collider-removed', (e) => this.removeTeleportMesh(e.detail))
    worldSceneEvents.addEventListener('ground-loaded', this.onGroundLoaded)
    if (worldSceneLoaded()) this.onGroundLoaded()
  }

  async start() {
    if (this.starting || (this.webXR && this.helper.state !== BABYLON.WebXRState.NOT_IN_XR)) return
    this.starting = true
    try {
      if (!this.webXR) await this.setupXR()
      if (!this.webXR?.baseExperience) return
      if (wantsGateway()) {
        try {
          await this.helper.enterXRAsync('immersive-ar', 'local-floor', this.webXR.renderTarget)
        } catch {
          await this.helper.enterXRAsync('immersive-vr', 'local-floor', this.webXR.renderTarget)
        }
      } else {
        await this.helper.enterXRAsync('immersive-vr', 'local-floor', this.webXR.renderTarget)
      }
    } catch (e) {
      console.error('Unable to enter VR', e)
      Snackbar.show('Unable to enter immersive: ' + ((e as any)?.message || e), PanelType.Danger)
    } finally {
      this.starting = false
    }
  }

  private async setupXR() {
    this.webXR = await this.scene.createDefaultXRExperienceAsync({
      outputCanvasOptions: { canvasOptions: { framebufferScaleFactor: 0.5, antialias: false } },
      disableDefaultUI: true,
      disableTeleportation: true,
      disableNearInteraction: true,
      pointerSelectionOptions: { enablePointerSelectionOnAllControllers: true, maxPointerDistance: this.controls.MAX_PICK_DISTANCE, disableScenePointerVectorUpdate: true },
    })

    if (!this.webXR || !this.webXR.baseExperience) {
      console.error('Error initializing webxr')
      this.webXR = null
      return
    }

    const camera = this.webXR.baseExperience.camera
    const manager = this.helper.sessionManager
    manager.onXRSessionEnded.add(() => {
      if (!this.webXR!.renderTarget.xrLayer) return
      // Otherwise Babylon sizes the canvas from the previous session's layer on re-entry.
      this.webXR!.renderTarget.xrLayer = null
      // Babylon keeps the WebGL eye targets. Only the browser can delete their framebuffer.
      const provider = (manager as any)._baseLayerRTTProvider
      for (const target of provider?._renderTargetTextures ?? []) {
        if (target.renderTarget) target.renderTarget._framebuffer = null
        target.dispose()
      }
    })
    this.scene.onPrePointerObservable.add((info) => {
      if ((this.build || this.panel || this.womp) && (info.event as PointerEvent).pointerType === 'xr') info.skipOnPointerObservable = true
    })

    this.helper.onInitialXRPoseSetObservable.add(() => {
      if (!wantsGateway()) camera.position.y = this.controls.body.position.y - EYE
      this.floorSnapPending = !this.resetXRFloorHeight(camera.position)
    })
    const leaveDialog = () => {
      if (this.helper.state === BABYLON.WebXRState.IN_XR) void this.helper.exitXRAsync().catch(() => {})
    }
    window.addEventListener('dialogopen', leaveDialog)
    this.scene.onDisposeObservable.addOnce(() => window.removeEventListener('dialogopen', leaveDialog))

    const autoClear = this.scene.autoClear
    const clearDepth = this.scene.autoClearDepthAndStencil
    const lod = this.scene.customLODSelector
    this.webXR.baseExperience.onStateChangedObservable.add((state) => {
      if (state === BABYLON.WebXRState.IN_XR) {
        // Eye positions can straddle a detail cutoff. Measure from the headset for both.
        this.scene.customLODSelector = (mesh) => mesh.getLOD(camera)
        // XR eye textures need fresh depth; the flat renderer disables clearing.
        this.scene.autoClear = true
        this.scene.autoClearDepthAndStencil = true
        this.entered = true
        if (isOculusQuest() && manager.sessionMode === 'immersive-vr') this.frames = new XRFrames(manager)
        this.controls.body.resetMotion()
        this.controls.flying = false
        this.syncBody()
        this.controls.resetFloor()
        try {
          manager.fixedFoveation = 0.5
        } catch {}
        return
      }
      this.resetInput()
      this.clearHighlight()
      this.setHint('')
      if (state === BABYLON.WebXRState.NOT_IN_XR && this.entered) {
        this.scene.customLODSelector = lod
        this.scene.autoClear = autoClear
        this.scene.autoClearDepthAndStencil = clearDepth
        this.entered = false
        this.frames = undefined
        if (this.controls.vehicleFeature) this.controls.stopVehicle()
        // PlayerCamera.place() reads the body, so Babylon's camera-only exit copy is lost.
        this.syncBody()
        this.controls.camera.rotation.copyFrom(camera.rotationQuaternion.toEulerAngles())
        this.controls.camera.place()
        this.controls.resetFloor()
        this.wasDriving = false
        if (this.xrTeleportation) this.xrTeleportation.teleportationEnabled = true
      }
    })

    const featuresManager = this.webXR.baseExperience.featuresManager
    if (this.scene.getEngine().isWebGPU) featuresManager.enableFeature(BABYLON.WebXRFeatureName.LAYERS, 'latest')

    this.xrTeleportation = featuresManager.enableFeature(BABYLON.WebXRFeatureName.TELEPORTATION, 'stable', {
      xrInput: this.webXR.input,
      floorMeshes: Array.from(this.teleportableMeshes),
      generateRayPathMesh: this.aimUpdate,
      // right stick teleports; left stick is free locomotion (see tick)
      forceHandedness: 'right',
    }) as BABYLON.WebXRMotionControllerTeleportation

    this.xrTeleportation.setSelectionFeature(this.webXR.pointerSelection)
    this.xrTeleportation.rotationEnabled = false
    // Babylon's blind backstep bypasses the arc and landing checks.
    this.xrTeleportation.backwardsMovementEnabled = false
    // Babylon snap turns are independent of the teleport target's rotation.
    this.xrTeleportation.rotationAngle = 0
    this.xrTeleportation.parabolicRayEnabled = true

    // The shipped Babylon 6.11.2 emits this on the camera, not the teleport feature.
    camera.onAfterCameraTeleport.add(() => this.teleportLanded())

    this.watchControllers()
    this.scene.onBeforeRenderObservable.add(this.tick)
  }

  private watchControllers() {
    const input = this.webXR!.input
    const bindController = (controller: BABYLON.WebXRInputSource) => {
      const bind = (mc: BABYLON.WebXRAbstractMotionController) => {
        if (mc.handedness === 'left') {
          mc.getMainComponent()?.onButtonStateChangedObservable.add((c) => {
            if (!c.changes.pressed?.current || !this.active || this.panel) return
            if (this.womp) return void this.womp.hop(this.wompStops)
            if (!this.xrTeleportation?.teleportationTargetMesh?.isVisible) void this.tagRun(controller)
          })
          mc.getComponentOfType('squeeze')?.onButtonStateChangedObservable.add((c) => {
            if (!c.changes.pressed || this.helper.state !== BABYLON.WebXRState.IN_XR) return
            if (!this.womp && !this.panel?.viewer) this.buildMenu(controller, c.pressed)
          })
          const stick = mc.getComponent('xr-standard-thumbstick')
          stick?.onButtonStateChangedObservable.add((c) => {
            if (!c.changes.pressed?.current || !this.active) return
            if (this.womp) return this.stow()
            if (this.panel) return this.closePanel()
            this.guide(!!this.build)
          })
          stick?.onAxisValueChangedObservable.add((v) => {
            this.stick.x = v.x
            this.stick.y = v.y
          })
          // X enters / exits a nearby ride
          mc.getComponent('x-button')?.onButtonStateChangedObservable.add((c) => {
            if (!c.changes.pressed?.current || this.helper.state !== BABYLON.WebXRState.IN_XR) return
            if (this.womp) return this.stow()
            if (this.panel) return this.closePanel()
            if (!this.build) return this.controls.tryEnterVehicle()
            if (this.build.tracked(this.helper.sessionManager) && this.controls.grid?.currentParcel(true) === this.build.parcel) this.build.undo()
          })
          mc.getComponent('y-button')?.onButtonStateChangedObservable.add((c) => {
            if (!c.changes.pressed?.current || this.helper.state !== BABYLON.WebXRState.IN_XR) return
            if (this.panel) return this.panel.next()
            this.slowWalk = !this.slowWalk
            this.walkHintUntil = Date.now() + 1500
            try {
              localStorage.setItem('xrWalkSpeed', this.slowWalk ? 'slow' : 'fast')
            } catch {}
          })
        } else {
          const stick = mc.getComponent('xr-standard-thumbstick')
          stick?.onButtonStateChangedObservable.add((c) => {
            if (!c.changes.pressed?.current || !this.active || this.panel) return
            if (this.womp) return this.stow()
            this.equip()
          })
          stick?.onAxisValueChangedObservable.add(({ x, y }) => {
            if (this.womp) {
              this.womp.extend = Math.abs(y) > STICK_DEADZONE ? -y : 0
              return
            }
            const pressure = (Math.min(1, Math.abs(x)) - STICK_DEADZONE) / (1 - STICK_DEADZONE)
            this.turnRate = Math.abs(y) > 0.7 || pressure <= 0 ? 0 : Math.sign(x) * pressure * TURN_SPEED
          })
          mc.getMainComponent()?.onButtonStateChangedObservable.add((c) => {
            if (this.womp) {
              if (c.changes.pressed?.current) this.womp.shutter()
              return
            }
            if (this.panel) {
              if (c.changes.pressed?.current) {
                this.panel.aim(controller)
                this.panel.choose()
              }
              return
            }
            if (!c.changes.pressed || !this.build || this.xrTeleportation?.teleportationTargetMesh?.isVisible) return
            if (!this.build.tracked(this.helper.sessionManager) || this.controls.grid?.currentParcel(true) !== this.build.parcel) return this.stopBuild()
            this.build.trigger(c.pressed)
          })
          mc.getComponentOfType('squeeze')?.onButtonStateChangedObservable.add((c) => {
            if (!this.panel && c.changes.pressed?.current) this.build?.grip()
          })
          mc.getComponent('a-button')?.onButtonStateChangedObservable.add((c) => {
            if (!this.womp) this.flyUp = c.pressed
            else if (c.changes.pressed?.current) this.womp.selfie = !this.womp.selfie
          })
          mc.getComponent('b-button')?.onButtonStateChangedObservable.add((c) => {
            if (!this.womp) this.flyDown = c.pressed
            else if (c.changes.pressed?.current) this.womp.shutter(3000)
          })
        }
      }
      if (controller.motionController) bind(controller.motionController)
      else controller.onMotionControllerInitObservable.addOnce(bind)
    }
    input.controllers.forEach(bindController)
    input.onControllerAddedObservable.add(bindController)
    input.onControllerRemovedObservable.add(() => this.resetInput())
  }

  get active() {
    return this.entered && this.helper.state === BABYLON.WebXRState.IN_XR
  }

  canPick(mesh: BABYLON.AbstractMesh) {
    if (this.panel || this.build || this.womp) return false
    if (!this.webXR || !mesh.isWorldMatrixFrozen || mesh.hasThinInstances) return true
    const hands = this.webXR.input.controllers
    if (!hands.length) return true
    // Babylon otherwise inverts every pickable mesh's matrix for each hand, even behind us.
    const time = this.helper.sessionManager.currentTimestamp
    if (time !== this.pickTime || hands.length !== this.rays.length) {
      this.pickTime = time
      this.rays.length = hands.length
      for (let i = 0; i < hands.length; i++) {
        const ray = (this.rays[i] ??= new BABYLON.Ray(BABYLON.Vector3.Zero(), BABYLON.Vector3.Forward()))
        hands[i].getWorldPointerRayToRef(ray)
      }
    }
    const { boundingBox: box, boundingSphere: sphere } = mesh.getBoundingInfo()
    const reach = this.controls.MAX_PICK_DISTANCE + sphere.radiusWorld
    for (let i = 0; i < this.rays.length; i++) {
      const ray = this.rays[i]
      if (BABYLON.Vector3.DistanceSquared(ray.origin, sphere.centerWorld) <= reach * reach && ray.intersectsBoxMinMax(box.minimumWorld, box.maximumWorld, 0.05)) return true
    }
    return false
  }

  private guide(build: boolean) {
    const rate = this.frames?.label
    this.review({
      title: build ? 'building' : 'getting around',
      subtitle: rate ? 'Click left stick to close    ' + rate : 'Click the left stick to show or hide controls',
      text: build
        ? 'Stand on a parcel you can edit.\nHold left grip for tools or to exit build.\nRight trigger to choose. Release left grip.\n\nBlocks     trigger to draw, grip to copy\nMy NFTs    pick a piece, aim at a wall\nMove art   hold trigger on an image or NFT\n           spread both grips to resize\nRelease trigger to place. X cancels or undoes.'
        : 'Left stick       walk or steer\nRight stick      turn gently or quickly\nPush it forward  aim, then release to teleport\nClick it         take out the Womp stick\nA / B            fly up / down\nY                switch walking speed\nTrigger          inspect art and links\nX                get in or out of a ride\nTeleport onto a ride to drive it.',
      alternate: !build && !this.build ? { label: 'Womp stick', run: () => this.equip() } : undefined,
      action: { label: build ? 'movement' : 'building', run: () => this.guide(!build) },
    })
  }

  private equip() {
    if (this.landing || (this.build && !this.build.paintTool)) return
    const hand = this.webXR?.input.controllers.find((c) => c.inputSource.handedness === 'right')
    if (!this.active || !hand || this.womp || this.posting || this.controls.vehicleFeature) return
    if (!app.signedIn) return this.review({ title: 'Womp stick', text: 'Sign in to take a Womp.' })
    this.turnRate = 0
    this.flyUp = this.flyDown = false
    const stick = new WompStick(hand, this.controls, (photo) => {
      if (this.womp !== stick) return
      this.stow()
      if (photo) this.reviewPhoto(photo)
      else this.review({ title: 'Could not take photo', text: 'Try again near a parcel.' })
    })
    this.womp = stick
    this.xrTeleportation?.detach()
    this.webXR!.pointerSelection.detach()
  }

  private stow() {
    if (!this.womp) return
    this.womp.dispose()
    this.womp = undefined
    this.setHint('')
    if (!this.active) return
    this.webXR!.pointerSelection.attach()
    this.xrTeleportation?.attach()
  }

  private reviewPhoto(photo: PendingWomp, error?: string) {
    const space = typeof photo.parcel.id === 'string'
    this.review({
      title: 'Womp',
      image: photo.image,
      subtitle: space ? 'On your profile' : 'Public broadcast',
      text: error || (space ? 'Happy with this shot?' : 'Posting notifies everyone in world.'),
      alternate: { label: 'Retake', run: () => this.equip() },
      action: {
        label: 'Post Womp',
        run: async () => {
          this.posting = true
          const result = await postWomp(photo, space ? WompType.ProfileOnly : WompType.Broadcast)
          this.posting = false
          if (!this.active) return
          if (!result.success) return this.reviewPhoto(photo, result.message)
          this.buildHint = 'Womp posted'
          this.buildUntil = Date.now() + 2500
        },
      },
    })
  }

  review(card: XRCard) {
    if (!this.active) return false
    if (this.panel || this.womp || this.posting) return true
    this.build?.cancel()
    this.setHint('')
    this.panel = new XRPanel(this.helper.camera, card, () => this.closePanel())
    return true
  }

  browser(title: string, text: string, open: () => void) {
    return this.review({
      title,
      subtitle: 'Continue in your browser?',
      text,
      action: {
        label: 'Leave VR to open',
        run: () =>
          void this.helper
            .exitXRAsync()
            .then(open)
            .catch(() => {}),
      },
    })
  }

  private closePanel() {
    this.panel?.dispose()
    this.panel = undefined
  }

  private async tagRun(left: BABYLON.WebXRInputSource) {
    const build = this.build
    const grid = this.controls.grid
    if (!build || !grid?.openWorldReady || grid.isolating || !build.tracked(this.helper.sessionManager) || grid.currentParcel(true) !== build.parcel) return
    const spot = await build.tagRun(this.visited)
    if (!spot || this.build !== build || !this.active || this.panel || grid.currentParcel(true) !== build.parcel) return
    if (spot.reset) this.visited.clear()
    this.visited.add(build.parcel.id as number)
    this.stopBuild()
    this.landing = { id: spot.id, tab: spot.tab, left, until: Date.now() + 15000 }
    window.persona.teleport({ position: new BABYLON.Vector3(spot.x, spot.y + CAMERA_HEIGHT, spot.z) })
  }

  private resumePaint(now: number) {
    const landing = this.landing!
    const grid = this.controls.grid
    if (now >= landing.until || !grid?.openWorldReady || this.controls.vehicleFeature || this.womp) {
      this.landing = undefined
      this.buildHint = 'Tag Run - spot unavailable'
      this.buildUntil = now + 3000
      return
    }
    const parcel = grid.currentParcel()
    if (parcel?.id !== landing.id || !parcel.canEdit || !parcel.voxelMesh || !parcel.field || !grid.isOpen) return
    this.landing = undefined
    this.buildMenu(landing.left, true)
    if (!this.build) return
    this.build.tray.tab = landing.tab
    this.build.tray.active = true
    this.build.menu(false)
  }

  private buildMenu(left: BABYLON.WebXRInputSource, open: boolean) {
    if (this.landing) return
    if (this.build?.holding || (!open && !this.build?.tray.mesh.isEnabled())) return
    this.closePanel()
    if (!open) {
      if (!this.build?.tray.active) return this.stopBuild()
      this.build.menu(false)
      return
    }
    if (this.controls.vehicleFeature) return
    if (this.build) return this.build.menu(true)
    const right = this.webXR!.input.controllers.find((c) => c.inputSource.handedness === 'right')
    const parcel = this.controls.grid?.currentParcel(true)
    if (!right || !parcel?.canEdit || !parcel.voxelMesh || !parcel.field) {
      this.buildHint = !right ? 'connect both controllers' : 'stand on a parcel you can edit'
      this.buildUntil = Date.now() + 3500
      return
    }
    window.ui?.deactivateTools()
    this.build = new XRBuild(this.scene, parcel, left, right)
    this.buildHint = ''
    this.buildUntil = 0
    const pointer = this.webXR?.pointerSelection
    if (pointer) pointer.displayLaserPointer = pointer.displaySelectionMesh = false
  }

  private stopBuild() {
    if (!this.build) return
    this.build.dispose()
    this.build = undefined
    this.buildUntil = 0
    const pointer = this.webXR?.pointerSelection
    if (pointer) pointer.displayLaserPointer = pointer.displaySelectionMesh = true
  }

  private resetInput() {
    this.landing = undefined
    this.visited.clear()
    this.wompStops.clear()
    this.stow()
    this.stopBuild()
    this.controls.body.resetMotion()
    this.stick.x = this.stick.y = 0
    this.turnRate = 0
    this.closePanel()
    this.flyUp = this.flyDown = false
    this.controls.vehicleSteer.forward = this.controls.vehicleSteer.turn = this.controls.vehicleSteer.climb = 0
  }

  private syncBody() {
    const camera = this.helper.camera
    const p = this.controls.body.position
    p.x = camera.position.x
    p.y = camera.position.y + EYE - xrHeight(camera)
    p.z = camera.position.z
  }

  private tick = () => {
    if (!this.webXR || this.helper.state !== BABYLON.WebXRState.IN_XR) return
    this.frames?.tick()
    const camera = this.helper.camera
    const height = xrHeight(camera)
    const dt = Math.min(0.05, this.scene.getEngine().getDeltaTime() / 1000 || 1 / 60)

    const driving = !!this.controls.vehicleFeature
    if (driving !== this.wasDriving) {
      this.wasDriving = driving
      this.clearHighlight()
      if (driving) {
        const b = this.controls.body.position
        this.seatPosition.set(b.x, b.y, b.z)
        camera.position.set(b.x, b.y + SITTING_EYE, b.z)
      }
      if (this.xrTeleportation) this.xrTeleportation.teleportationEnabled = !driving
    }

    if (this.turnRate && (driving || this.controls.movementEnabled) && !this.xrTeleportation?.teleportationTargetMesh?.isVisible) {
      const yaw = this.turnRate * dt * (this.scene.useRightHandedSystem ? -1 : 1)
      BABYLON.Quaternion.RotationYawPitchRollToRef(yaw, 0, 0, this.turn)
      this.turn.multiplyToRef(camera.rotationQuaternion, camera.rotationQuaternion)
    }

    const now = Date.now()
    if (this.landing) this.resumePaint(now)
    if (now - this.rideScanAt > 500) {
      this.rideScanAt = now
      this.scanRides(camera.position)
    }
    if (this.build) {
      if (driving || this.controls.grid?.currentParcel() !== this.build.parcel || !this.build.tracked(this.helper.sessionManager)) {
        this.stopBuild()
      } else if (!this.build.writable()) {
        this.stopBuild()
        this.buildHint = 'building unavailable - check access'
        this.buildUntil = now + 4000
      } else {
        const blocked = this.panel || this.xrTeleportation?.teleportationTargetMesh?.isVisible
        if (blocked) this.build.cancel()
        const hint = this.build.tick(!!this.womp || !!this.panel)
        const left = !blocked && this.build.tap()
        if (left) void this.tagRun(left)
        if (hint !== this.buildHint) this.buildUntil = now + 2000
        this.buildHint = hint
      }
    }
    // aim observable only fires while aiming - drop a stale glow once the arc is gone
    if (this.highlighted && now - this.highlightAt > 300) this.clearHighlight()
    if (this.womp) {
      const left = this.webXR.input.controllers.find((c) => c.inputSource.handedness === 'left')
      this.setHint(this.womp.tick(dt, left, !this.build))
    } else if (this.posting) {
      this.setHint('Posting Womp...')
    } else if (this.panel) {
      if (this.panel.distant(camera)) this.closePanel()
      else {
        this.panel.viewer?.tick(this.webXR.input.controllers, this.helper.sessionManager)
        for (const c of this.webXR.input.controllers) if (c.inputSource.handedness === 'right') this.panel.aim(c)
      }
    } else {
      this.setHint(now < this.buildUntil ? this.buildHint : now < this.walkHintUntil ? (this.slowWalk ? 'slow walk' : 'fast walk') : '')
    }

    const x = Math.abs(this.stick.x) > STICK_DEADZONE ? this.stick.x : 0
    const y = Math.abs(this.stick.y) > STICK_DEADZONE ? this.stick.y : 0
    const fly = (this.flyUp ? 1 : 0) - (this.flyDown ? 1 : 0)

    if (driving) {
      // stick forward pushes -y; updateVehicle does the rest
      this.controls.vehicleSteer.forward = -y
      this.controls.vehicleSteer.turn = x
      this.controls.vehicleSteer.climb = fly
      // Move with the seat without undoing tracked leaning or standing.
      const b = this.controls.body.position
      camera.position.x += b.x - this.seatPosition.x
      camera.position.y += b.y - this.seatPosition.y
      camera.position.z += b.z - this.seatPosition.z
      this.seatPosition.set(b.x, b.y, b.z)
      return
    }

    this.syncBody()
    const body = this.controls.body
    if (!this.controls.movementEnabled) return
    if (fly) this.controls.flying = true
    body.flying = this.controls.flying
    body.noclip = false
    if (body.flying || this.floorSnapPending) body.gravity = false
    camera.rotationQuaternion.toEulerAnglesToRef(this.angles)
    const yaw = this.angles.y
    const sin = Math.sin(yaw)
    const cos = Math.cos(yaw)
    const length = Math.max(1, Math.hypot(x, y))
    this.controls.move.set((x * cos - y * sin) / length, fly, (-x * sin - y * cos) / length)
    const speed = body.speed
    body.speed = this.slowWalk ? 1.5 : MOVE_SPEED
    body.step(this.controls.move, dt, true)
    body.speed = speed
    this.controls.move.setAll(0)
    camera.position.set(body.position.x, body.position.y - EYE + height, body.position.z)
  }

  onGroundLoaded = () => {
    // island ground meshes are the streets - without these you can only teleport onto parcels
    getWorldTerrain()?.groundMeshes.forEach((mesh) => this.addTeleportMesh(mesh))
    if (this.entered && this.floorSnapPending) this.floorSnapPending = !this.resetXRFloorHeight(this.helper.camera.position)
  }

  // --- ride entry: teleport onto it to drive ---

  /** keep nearby rides registered as teleport targets */
  private scanRides(camPos: BABYLON.Vector3) {
    const parcels = this.controls.grid?.parcels
    if (!parcels) return
    const seen = new Set<BABYLON.AbstractMesh>()
    for (const parcel of parcels.values()) {
      for (const f of parcel.featuresList || []) {
        if (f?.type !== 'ride') continue
        const ride = f as Ride
        if (!ride.mesh || ride.disposed) continue
        const p = ride.absolutePosition
        if (!p || BABYLON.Vector3.DistanceSquared(camPos, p) > RIDE_SCAN_RANGE * RIDE_SCAN_RANGE) continue
        seen.add(ride.mesh)
        if (!this.rideMeshes.has(ride.mesh)) {
          this.rideMeshes.set(ride.mesh, ride)
          this.xrTeleportation?.addFloorMesh(ride.mesh)
        }
      }
    }
    for (const mesh of this.rideMeshes.keys()) {
      if (seen.has(mesh)) continue
      this.rideMeshes.delete(mesh)
      this.xrTeleportation?.removeFloorMesh(mesh)
      if (this.highlighted === mesh) this.clearHighlight()
    }
  }

  private rideFree(ride: Ride | null | undefined): ride is Ride {
    return !!ride && !ride.disposed && (!ride.driverUuid || ride.driverUuid === this.controls.persona.uuid)
  }

  private clipArc(points: BABYLON.Vector3[]) {
    const world = physics()
    if (!world) return true
    const hand = this.webXR!.input.controllers.find((c) => c.inputSource.handedness === 'right')
    let from = this.helper.camera.position
    // Babylon starts its curved pick mid-air. Check the hand and the actual drawn path.
    for (let i = hand ? -1 : 0; i < points.length; i++) {
      const to = i < 0 ? hand!.pointer.absolutePosition : points[i]
      to.subtractToRef(from, this.segment)
      this.wallRay.origin = from
      const hit = world.castRay(this.wallRay, 1, true, RAPIER.QueryFilterFlags.ONLY_FIXED, PLAYER_QUERY)
      if (hit) {
        BABYLON.Vector3.LerpToRef(from, to, hit.timeOfImpact, this.segment)
        // Allow the floor itself within 2 cm of the picked point.
        if (BABYLON.Vector3.DistanceSquared(this.segment, points[points.length - 1]) < 0.02 ** 2) return false
        points.fill(this.segment, Math.max(0, i))
        return true
      }
      from = to
    }
    return false
  }

  private wet(point: BABYLON.Vector3) {
    if (point.y > OCEAN_HEIGHT_OFFSET) return false
    this.waterRay.origin.set(point.x, OCEAN_HEIGHT_OFFSET + 1, point.z)
    return this.scene.pickWithRay(this.waterRay, waterMesh, true)?.hit
  }

  private aimUpdate = (points: BABYLON.Vector3[], pick: BABYLON.PickingInfo) => {
    const mesh = pick?.pickedMesh
    const ride = mesh ? (this.rideMeshes.get(mesh) ?? this.rideMeshes.get(mesh.parent as BABYLON.AbstractMesh)) : null
    const blocked = this.clipArc(points) || this.wet(pick.pickedPoint!) || (!ride && (pick.getNormal(true, false)?.y ?? 0) < 0.7)
    const teleport = this.xrTeleportation!
    teleport.skipNextTeleportation = blocked
    teleport.teleportationTargetMesh?.setEnabled(!blocked)
    const target = !blocked && this.rideFree(ride) && !this.controls.vehicleFeature ? ride.mesh : null
    if (this.highlighted !== target) this.clearHighlight()
    if (target) {
      target.renderOverlay = true
      target.overlayColor = this.highlightColor
      this.highlighted = target
      this.highlightAt = Date.now()
    }
    const instance = this.arc?.isDisposed() ? undefined : this.arc
    return (this.arc = BABYLON.MeshBuilder.CreateLines('teleportation path line', { points, instance, updatable: true }, this.scene))
  }

  private clearHighlight() {
    if (this.highlighted) this.highlighted.renderOverlay = false
    this.highlighted = null
  }

  private teleportLanded() {
    this.closePanel()
    this.build?.cancel()
    this.floorSnapPending = false
    this.controls.body.resetMotion()
    if (this.controls.vehicleFeature) this.controls.stopVehicle()
    this.controls.flying = false
    this.syncBody()
    this.controls.resetFloor()
    const ride = this.highlighted ? this.rideMeshes.get(this.highlighted) : null
    this.clearHighlight()
    if (!this.controls.vehicleFeature && this.rideFree(ride)) this.controls.enterVehicle(ride)
  }

  // --- in-world hints (the DOM hint never renders in a headset) ---

  private setHint(text: string) {
    if (text === this.hintText) return
    this.hintText = text
    if (!text) {
      this.hintMesh?.setEnabled(false)
      return
    }
    if (!this.hintMesh) {
      this.hintTexture = new BABYLON.DynamicTexture('xr-hint', { width: 1024, height: 192 }, this.scene, false)
      this.hintTexture.hasAlpha = true
      const mat = new BABYLON.StandardMaterial('xr-hint', this.scene)
      mat.emissiveTexture = this.hintTexture
      mat.opacityTexture = this.hintTexture
      mat.disableLighting = true
      mat.backFaceCulling = false
      this.hintMesh = BABYLON.MeshBuilder.CreatePlane('xr-hint', { width: 1.6, height: 0.3 }, this.scene)
      this.hintMesh.material = mat
      this.hintMesh.parent = this.helper.camera
      this.hintMesh.renderingGroupId = 3
      this.hintMesh.isPickable = false
    }
    this.hintMesh.position.set(0, this.build || this.womp ? -0.55 : -0.32, this.scene.useRightHandedSystem ? -1.6 : 1.6)
    const ctx = this.hintTexture!.getContext() as CanvasRenderingContext2D
    ctx.clearRect(0, 0, 1024, 192)
    ctx.shadowBlur = 8
    ctx.shadowColor = defaultColors[2]
    ctx.fillStyle = defaultColors[0]
    ctx.font = 'bold 60px monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const split = text.lastIndexOf(' - ')
    if (split > 0 && !text.includes('\n') && ctx.measureText(text).width > 940) text = text.slice(0, split) + '\n' + text.slice(split + 3)
    const lines = text.split('\n')
    lines.forEach((line, i) => ctx.fillText(line, 512, lines.length === 1 ? 96 : 56 + 80 * i, 940))
    this.hintTexture!.update()
    this.hintMesh.setEnabled(true)
  }

  resetXRFloorHeight(positionInWorld: BABYLON.Vector3): boolean {
    if (!this.webXR) return false

    const camera = this.webXR.baseExperience.camera
    const ray = new BABYLON.Ray(positionInWorld.clone(), BABYLON.Vector3.Down(), 5)
    const floor = (mesh: BABYLON.AbstractMesh) => this.teleportableMeshes.has(mesh)
    let pickResult = this.scene.pickWithRay(ray, floor)
    if (!pickResult?.hit) {
      // At y=0 the street is above the headset; a downward ray alone never recovers.
      ray.origin.y += 2
      ray.length += 2
      pickResult = this.scene.pickWithRay(ray, floor)
    }
    if (!pickResult?.hit || !pickResult.pickedPoint) return false
    // Babylon adds tracked height on the first frame. Only late floor snaps need it here.
    camera.position.y = pickResult.pickedPoint.y + (this.entered ? xrHeight(camera) : 0)
    return true
  }

  addTeleportMesh(mesh: BABYLON.AbstractMesh) {
    if (this.teleportableMeshes.has(mesh)) return
    this.teleportableMeshes.add(mesh)
    mesh.onDisposeObservable.addOnce(() => this.removeTeleportMesh(mesh))
    if (this.xrTeleportation) this.xrTeleportation.addFloorMesh(mesh)
  }

  removeTeleportMesh(mesh: BABYLON.AbstractMesh) {
    this.teleportableMeshes.delete(mesh)
    if (this.xrTeleportation) this.xrTeleportation.removeFloorMesh(mesh)
  }
}
