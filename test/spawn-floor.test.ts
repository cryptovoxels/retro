import { setCameraPosition } from '../src/utils/camera'
import { decodeCoords } from '../common/helpers/utils'
import { EYE } from '../src/controls/utils/player-body'
import { expect, test, vi } from 'vitest'
import Controls from '../src/controls/controls'
import PlayerCamera from '../src/controls/utils/player-camera'
import Grid from '../src/grid'
import { addCuboid, initPhysics, physics, removeCollider, stepPhysics } from '../src/physics/world'

vi.mock('../src/avatar', () => ({ default: class {} }))
vi.mock('../src/parcel', () => ({ default: class {} }))
vi.mock('../web/src/state', () => ({}))
vi.mock('../web/src/components/panel', () => ({}))
vi.mock('../src/init/world-scene', () => ({ createWorldScene: vi.fn() }))

class TestControls extends Controls {
  createCamera() {
    return new PlayerCamera('spawn', new BABYLON.Vector3(0, 2.5, 0), this.scene)
  }
  addControls() {}
}

test('gravity waits for the world and the parcel at the final spawn', async () => {
  await initPhysics()
  const engine = new BABYLON.NullEngine()
  const scene = new BABYLON.Scene(engine)
  const parcel = { featuresActive: true, floorReady: false }
  const nearbyLots = vi.fn(async () => [{ id: 42 }])
  const grid = Object.assign(Object.create(Grid.prototype), {
    currentW: 0,
    connectWorld() {
      grid.workerAPI = { nearbyLots }
    },
    mountParcelFromHTML() {},
    getByID: () => parcel,
  })
  vi.stubGlobal('grid', grid)
  vi.stubGlobal('config', { isMultiuser: false })
  vi.stubGlobal('persona', { update() {}, isSwimming() {}, firstPersonView: true })
  vi.spyOn(engine, 'getDeltaTime').mockReturnValue(1000 / 60)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {} } as any)
  const controls = new TestControls(scene, document.createElement('canvas'))
  vi.stubGlobal('connector', { controls })
  async function advance() {
    for (let i = 0; i < 60; i++) {
      scene.onBeforeRenderObservable.notifyObservers(scene)
      stepPhysics(1 / 60)
      await Promise.resolve()
    }
  }
  try {
    await advance()
    expect(controls.body.gravity).toBe(false)
    expect(controls.body.position.y).toBeCloseTo(2.5)

    await grid.switchWorld(0)
    const { x, z } = controls.body.position
    expect(nearbyLots).toHaveBeenCalledWith([x, 2.5, z], 4)
    addCuboid('street', { x: 2, y: 0.5, z: 2 }, { x, y: -0.5, z })
    await advance()
    expect(controls.body.position.y).toBeCloseTo(2.5)

    addCuboid('spawn-floor', { x: 2, y: 0.5, z: 2 }, { x, y: 0.24, z })
    await advance()
    expect(controls.body.grounded).toBe(true)
    expect(controls.body.position.y).toBeCloseTo(2.39, 1)

    // The saved height can round down, leaving the feet inside a thin floor.
    controls.body.position.y = 2.5
    controls.resetFloor()
    addCuboid('spawn-floor', { x: 2, y: 0.05, z: 2 }, { x, y: 1.2, z })
    await advance()
    expect(controls.body.position.y).toBeCloseTo(2.9, 1)

    controls.body.position.y = 5
    controls.resetFloor()
    parcel.floorReady = true
    await advance()
    expect(controls.body.grounded).toBe(true)

    // Older seated Womps can put the eye only 25 cm above a thin floor.
    parcel.floorReady = false
    controls.body.position.y = decodeCoords('N@2U').position.y
    controls.resetFloor()
    await advance()
    expect(controls.body.position.y).toBeCloseTo(4.5)
    addCuboid('spawn-floor', { x: 2, y: 0.05, z: 2 }, { x, y: 4.2, z })
    parcel.floorReady = true
    await advance()
    expect(controls.body.position.y).toBeCloseTo(4.25 + EYE, 1)
    expect(controls.body.grounded).toBe(true)
  } finally {
    if (controls.body.blocker) physics()!.removeRigidBody(controls.body.blocker)
    removeCollider('spawn-floor')
    removeCollider('street')
    scene.dispose()
    engine.dispose()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

test('a seated VR Womp saves standing eye height on the same floor', () => {
  const camera = Object.create(BABYLON.WebXRCamera.prototype)
  camera.rotationQuaternion = BABYLON.Quaternion.RotationYawPitchRoll(Math.PI / 2, 0, 0)
  const position = new BABYLON.Vector3(17.32, 4.25 + 0.7, -23.4)
  const controls = {
    scene: { activeCamera: camera },
    camera: { rotation: BABYLON.Vector3.Zero() },
    persona: { position },
    body: { position: { x: position.x, y: 4.25 + EYE, z: position.z } },
  }
  const saved = decodeCoords(Controls.prototype.getCoords.call(controls as any))
  expect(saved.position.y).toBeCloseTo(4.25 + EYE)
  expect(saved.rotation?.y).toBeCloseTo(Math.PI / 2)
  expect(position.y).toBeCloseTo(4.95)

  // A different headset supplies its own height exactly once.
  Object.defineProperties(camera, {
    realWorldHeight: { value: 1.8 },
    _xrSessionManager: { value: { inXRFrameLoop: true } },
    position: { value: BABYLON.Vector3.Zero() },
    onBeforeCameraTeleport: { value: new BABYLON.Observable() },
    onAfterCameraTeleport: { value: new BABYLON.Observable() },
  })
  setCameraPosition(controls.scene as any, saved.position)
  expect(camera.position.y).toBeCloseTo(4.25 + 1.8)

  controls.scene.activeCamera = controls.camera
  expect(Controls.prototype.getCoords.call(controls as any)).toBe('N@17E,24S,2U')
})
