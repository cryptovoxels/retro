import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import XROverlay from '../src/controls/webxr'
import { addCuboid, addVoxels, initPhysics, removeCollider, stepPhysics } from '../src/physics/world'

vi.mock('../src/init/world-scene', () => ({}))
vi.mock('../src/controls/xr-build', () => ({ default: class {} }))

let scene: BABYLON.Scene
let xr: XROverlay
let stick: BABYLON.Observable<{ x: number; y: number }>
const origin = new BABYLON.Vector3(0, 1, 0)
const direction = BABYLON.Vector3.Zero()

beforeEach(async () => {
  await initPhysics()
  addCuboid('floor', { x: 10, y: 0.5, z: 10 }, { x: 0, y: -0.5, z: 0 })
  scene = new BABYLON.Scene(new BABYLON.NullEngine())
  const helper = new (BABYLON.WebXRExperienceHelper as any)(scene)
  helper.camera.position.set(0, 1.65, 0)
  helper.camera.getViewMatrix(true)
  helper.sessionManager.currentFrame = { getViewerPose: () => ({ transform: { position: { y: 1.65 } } }) }
  stick = new BABYLON.Observable()
  const hand = {
    uniqueId: 'right',
    inputSource: { handedness: 'right', targetRayMode: 'tracked-pointer', gamepad: {} },
    pointer: { absolutePosition: origin },
    motionController: { getComponentOfType: (type: string) => (type === 'thumbstick' ? { onAxisValueChangedObservable: stick } : null), getComponent: () => null, getMainComponent: () => null },
    getWorldPointerRayToRef(ray: BABYLON.Ray) {
      ray.origin.copyFrom(origin)
      ray.direction.copyFrom(direction)
    },
  }
  const input = { xrCamera: helper.camera, controllers: [hand], onControllerAddedObservable: new BABYLON.Observable(), onControllerRemovedObservable: new BABYLON.Observable() }
  vi.spyOn(scene, 'createDefaultXRExperienceAsync').mockResolvedValue({ baseExperience: helper, input } as any)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ beginPath() {}, arc() {}, fill() {}, stroke() {}, closePath() {} } as any)
  xr = new XROverlay(scene, document.createElement('canvas'), {
    body: { position: {}, resetMotion() {} },
    camera: { rotation: BABYLON.Vector3.Zero(), place() {} },
    vehicleSteer: {},
    resetFloor() {},
  } as any)
  xr.addTeleportMesh(BABYLON.MeshBuilder.CreateGround('floor', { width: 20, height: 20 }, scene))
  await (xr as any).setupXR()
  xr.xrTeleportation!.attach()
})

afterEach(() => {
  removeCollider('wall')
  removeCollider('floor')
  scene.getEngine().dispose()
  vi.restoreAllMocks()
})

function aim(slope = -0.25) {
  direction.set(0, slope, 1).normalize()
  stepPhysics(1 / 60)
  stick.notifyObservers({ x: 0, y: -1 })
  ;(xr.xrTeleportation as any)._onXRFrame()
  const target = xr.xrTeleportation!.teleportationTargetMesh!
  return target.isVisible && target.isEnabled()
}

it('sizes the canvas from the new headset layer on VR re-entry', async () => {
  const engine = scene.getEngine()
  const manager = xr.helper.sessionManager
  vi.spyOn(engine, 'getRenderingCanvas').mockReturnValue(xr.canvas)
  const resize = vi.spyOn(engine, 'setSize')
  const target = new BABYLON.WebXRManagedOutputCanvas(manager, { canvasElement: xr.canvas })
  xr.webXR!.renderTarget = target
  const session = (manager.session = { updateRenderState() {} } as XRSession)
  ;(manager as any)._xrNavigator = { xr: {} }
  for (const width of [1800, 1800, 2048]) {
    vi.spyOn(target as any, '_createXRLayer').mockReturnValue({ framebuffer: {}, framebufferWidth: width, framebufferHeight: 1024 })
    manager.onXRSessionInit.notifyObservers(session)
    manager.updateRenderState({ baseLayer: await target.initializeXRLayerAsync(session) })
    expect(resize).toHaveBeenLastCalledWith(width, 1024)
    const eye = manager.getRenderTargetTextureForEye('left')!
    expect(scene.textures).toContain(eye)
    manager.onXRSessionEnded.notifyObservers(null)
    expect(scene.textures).not.toContain(eye)
  }
})

it('switches detail for both eyes together at a distance cutoff', () => {
  const head = xr.helper.camera
  const states = xr.helper.onStateChangedObservable
  const original = scene.customLODSelector
  const mesh = BABYLON.MeshBuilder.CreateBox('detail', {}, scene)
  mesh.addLODLevel(16, null)
  const eye = head.rigCameras[0]
  function visible(x: number) {
    eye.position.copyFrom(head.position)
    eye.position.x += x
    eye.getViewMatrix(true)
    return (scene.customLODSelector ? scene.customLODSelector(mesh, eye) : mesh.getLOD(eye)) === mesh
  }
  states.notifyObservers(BABYLON.WebXRState.IN_XR)
  for (const distance of [15.99, 16.01]) {
    mesh.position.set(distance * 0.6, head.position.y, distance * 0.8)
    mesh.computeWorldMatrix(true)
    expect([visible(-0.032), visible(0.032)]).toEqual([distance < 16, distance < 16])
  }
  states.notifyObservers(BABYLON.WebXRState.NOT_IN_XR)
  expect(scene.customLODSelector).toBe(original)
})

it('clips the beam at a solid wall and cancels release until the path opens', () => {
  addCuboid('wall', { x: 2, y: 2, z: 0.1 }, { x: 0, y: 1, z: 2 })
  expect(aim()).toBe(false)
  expect(scene.getMeshByName('teleportation path line')!.getBoundingInfo().boundingBox.maximum.z).toBeCloseTo(1.9)
  stick.notifyObservers({ x: 0, y: 0 })
  expect(xr.helper.camera.position.z).toBe(0)
  removeCollider('wall')
  expect(aim()).toBe(true)
  stick.notifyObservers({ x: 0, y: 0 })
  expect(xr.helper.camera.position.z).toBeCloseTo(4)
})

it('allows crossing water but rejects a submerged destination', () => {
  xr.controls.flying = true
  const water = BABYLON.MeshBuilder.CreateGround('ocean_clipped_test', { width: 2, height: 2 }, scene)
  water.position.set(0, 0.25, 2)
  water.computeWorldMatrix(true)
  expect(aim()).toBe(true)
  water.position.z = 4
  water.computeWorldMatrix(true)
  expect(aim()).toBe(false)
  stick.notifyObservers({ x: 0, y: 0 })
  expect(xr.helper.camera.position.z).toBe(0)
  expect(xr.controls.flying).toBe(true)
  const bridge = BABYLON.MeshBuilder.CreateGround('bridge', { width: 3, height: 3 }, scene)
  bridge.position.set(0, 0.5, 4)
  bridge.computeWorldMatrix(true)
  xr.addTeleportMesh(bridge)
  expect(aim(-0.125)).toBe(true)
})

it('passes through a gap in a voxel wall and stops when the gap is filled', () => {
  const blocks = [-1, 0, 0, 1, 0, 0, 0, 1, 0]
  const at = { x: -0.25, y: 0.25, z: 1.75 }
  addVoxels('wall', new Int32Array(blocks), at)
  expect(aim()).toBe(true)
  blocks.push(0, 0, 0)
  addVoxels('wall', new Int32Array(blocks), at)
  expect(aim()).toBe(false)
})

it('checks the rising part of the arc and allows a clear throw over a low wall', () => {
  addCuboid('wall', { x: 1, y: 1, z: 0.1 }, { x: 0, y: 1, z: 1 })
  expect(aim(0.4)).toBe(false)
  addCuboid('wall', { x: 1, y: 0.5, z: 0.1 }, { x: 0, y: 0.5, z: 1 })
  expect(aim(0.4)).toBe(true)
  stick.notifyObservers({ x: 0, y: 0 })
  expect(xr.helper.camera.position.z).toBeGreaterThan(5)
})

it('rejects the vertical side of a mesh that also contains walkable faces', () => {
  const wall = BABYLON.MeshBuilder.CreateBox('parcel', { size: 1 }, scene)
  wall.position.set(0, 0.5, 2)
  wall.computeWorldMatrix(true)
  xr.addTeleportMesh(wall)
  expect(aim()).toBe(false)
  stick.notifyObservers({ x: 0, y: 0 })
  expect(xr.helper.camera.position.z).toBe(0)
})
