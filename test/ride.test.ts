import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Controls from '../src/controls/controls'
import PlayerCamera from '../src/controls/utils/player-camera'
import { Ride } from '../src/features/vox-model'
import { VOX_SCALE } from '../common/vox-import/utils'

vi.mock('../src/avatar', () => ({ default: class {} }))
vi.mock('../src/parcel', () => ({ default: class {} }))
vi.mock('../src/ui/features', () => ({ FeatureEditor: class {} }))
vi.mock('../web/src/components/editor', () => ({}))
vi.mock('../web/src/state', () => ({}))
vi.mock('../src/init/world-scene', () => ({}))
vi.mock('../src/tools/gizmos', () => ({}))

class Driver extends Controls {
  createCamera() {
    return new PlayerCamera('camera', BABYLON.Vector3.Zero(), this.scene)
  }
  addControls() {}
  tick() {
    ;(this as any).updateVehicle()
  }
}

let scene: BABYLON.Scene
let controls: Driver
let car: Ride
let mesh: BABYLON.Mesh
const save = vi.fn()
const send = vi.fn((patch) => car.receiveState(patch.car))
const key = (code: string, target: EventTarget = document) => target.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }))

beforeEach(() => {
  vi.useFakeTimers()
  const noop = () => {}
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ beginPath: noop, moveTo: noop, lineTo: noop, stroke: noop } as any)
  scene = new BABYLON.Scene(new BABYLON.NullEngine())
  vi.spyOn(scene.getEngine(), 'getDeltaTime').mockReturnValue(50)
  controls = new Driver(scene, document.createElement('canvas'))
  const persona = { uuid: 'me', position: BABYLON.Vector3.Zero() }
  vi.stubGlobal('persona', persona)
  vi.stubGlobal('connector', { controls, persona })
  car = new Ride(scene, { canEdit: true, parkedRides: 0, sendPatch: save, sendStatePatch: send } as any, 'car', { type: 'ride', position: [0, 0, 0], flyable: true } as any)
  mesh = BABYLON.MeshBuilder.CreateBox('ride', {}, scene)
  mesh.setPreTransformMatrix(BABYLON.Matrix.Scaling(VOX_SCALE, VOX_SCALE, VOX_SCALE))
  car.mesh = mesh as any
  vi.spyOn(car, 'regenerate').mockResolvedValue()
})

afterEach(() => {
  scene.getEngine().dispose()
  document.querySelector('.vehicle-drive-hint')?.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the seat in model metres after voxel import, rotation and scaling', () => {
  mesh.scaling.set(2, 3, 4)
  mesh.rotation.y = Math.PI / 2
  car.description.driveSeatOffset = [1, 1.2, 0.5]
  controls.enterVehicle(car)
  controls.tick()
  expect(controls.body.position).toMatchObject({ x: expect.closeTo(2), y: expect.closeTo(3.6), z: expect.closeTo(-2) })
})

it('saves edits without reloading the ride or saving again on exit', () => {
  controls.enterVehicle(car)
  mesh.position.z = 5
  key('KeyT')
  key('KeyG')
  key('KeyR')
  controls.tick()
  key('KeyG')
  expect(car.description.driveYawOffset).toBeCloseTo(Math.PI / 2)
  expect(car.description.driveSeatOffset?.[1]).toBeGreaterThan(1.2)
  expect(mesh.position.z).toBe(5)
  controls.stopVehicle()
  expect(car.regenerate).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledTimes(2)
})

it.each(['other', null])('releases controls without taking the ride back when driver changes to %s', (driverUuid) => {
  controls.enterVehicle(car)
  mesh.position.z = 10
  send.mockClear()
  car.receiveState({ driverUuid, recall: !driverUuid, position: [0, 0, 0], rotation: [0, 0, 0] })
  controls.tick()
  expect(controls.vehicleFeature).toBeNull()
  expect(controls.body.noclip).toBe(false)
  expect(controls.firstPersonView).toBe(true)
  expect(car.driverUuid).toBe(driverUuid)
  expect(send).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('ignores typing and releases the throttle on focus loss', () => {
  controls.enterVehicle(car)
  const input = document.body.appendChild(document.createElement('input'))
  key('KeyW', input)
  input.remove()
  controls.tick()
  expect(mesh.position.z).toBe(0)
  key('KeyW')
  controls.tick()
  expect(mesh.position.z).toBeCloseTo(-0.2)
  window.dispatchEvent(new Event('blur'))
  controls.tick()
  expect(mesh.position.z).toBeCloseTo(-0.2)
  controls.stopVehicle()
  expect(save).not.toHaveBeenCalled()
})

it('returns to the current parking spot when another visitor recalls an old layout', () => {
  car.description.position = [3, 1, -2]
  car.description.rotation = [0, Math.PI, 0]
  car.receiveState({ driverUuid: null, recall: true, position: [3, 1, 4], rotation: [0, 0, 0] })
  expect(mesh.position.asArray()).toEqual([3, 1, -2])
  expect(mesh.rotation.y).toBe(Math.PI)
  vi.advanceTimersByTime(120000)
  expect(send).not.toHaveBeenCalled()
})

it.each([1, 500])('parks for two minutes after exiting %i metres from home', (distance) => {
  controls.enterVehicle(car)
  mesh.position.x = distance
  mesh.rotation.y = 1
  controls.stopVehicle()
  expect(car.driverUuid).toBeNull()
  expect(car.parcel.parkedRides).toBe(1)
  vi.advanceTimersByTime(119999)
  expect(mesh.position.x).toBe(distance)
  expect(mesh.rotation.y).toBe(1)
  vi.advanceTimersByTime(1)
  expect(mesh.position.x).toBe(0)
  expect(car.parcel.parkedRides).toBe(0)
})

it('uses the original exit time when receiving a parked ride', () => {
  car.receiveState({ driverUuid: null, emptySince: Date.now() - 90000, position: [500, 0, 0], rotation: [0, 1, 0] })
  vi.advanceTimersByTime(29999)
  expect(mesh.position.x).toBe(500)
  vi.advanceTimersByTime(1)
  expect(mesh.position.x).toBe(0)
  expect(send).toHaveBeenCalledOnce()
})

it('cancels recall when someone takes the parked ride', () => {
  car.receiveState({ driverUuid: null, emptySince: Date.now() - 119000, position: [500, 0, 0], rotation: [0, 1, 0] })
  controls.enterVehicle(car)
  vi.advanceTimersByTime(1000)
  expect(mesh.position.x).toBe(500)
  expect(car.driverUuid).toBe('me')
  expect(car.parcel.parkedRides).toBe(0)
})

it('cancels the empty timer on recall', () => {
  car.receiveState({ driverUuid: null, emptySince: Date.now() })
  car.receiveState({ driverUuid: null, emptySince: null, recall: true, position: [0, 0, 0], rotation: [0, 0, 0] })
  vi.advanceTimersByTime(120000)
  expect(car.parcel.parkedRides).toBe(0)
  expect(send).not.toHaveBeenCalled()
})

it('skips occupied rides for mobile and controller entry', () => {
  const busy = { type: 'ride', driverUuid: 'other', mesh, boundingBox: mesh.getBoundingInfo().boundingBox }
  vi.stubGlobal('grid', { parcels: new Map([[1, { featuresList: [busy, car] }]]) })
  controls.tryEnterVehicle()
  expect(controls.vehicleFeature).toBe(car)
})

it('steers, climbs and exits without jumping or writing to the parcel every frame', () => {
  controls.enterVehicle(car)
  const jump = vi.spyOn(controls.body, 'jump')
  controls.jump()
  expect(jump).not.toHaveBeenCalled()
  key('Space')
  controls.vehicleSteer.turn = 1
  controls.tick()
  expect(mesh.rotation.y).toBeCloseTo(0.08)
  expect(mesh.position.y).toBeCloseTo(0.2)
  vi.advanceTimersByTime(2500)
  controls.tick()
  expect(send).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(500)
  controls.tick()
  expect(send).toHaveBeenCalledTimes(2)
  controls.stopVehicle()
  expect(send).toHaveBeenLastCalledWith({ car: expect.objectContaining({ driverUuid: null }) })
  expect(controls.vehicleSteer.turn).toBe(0)
})
