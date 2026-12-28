import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import XRViewer from '../src/controls/xr-viewer'

let scene: BABYLON.Scene
let viewer: XRViewer
let art: BABYLON.AbstractMesh
let anchor: BABYLON.Matrix
let manager: any
let left: any
let right: any

function hand(handedness: string, x: number) {
  const squeeze = { pressed: false }
  const absolutePosition = BABYLON.Vector3.Zero()
  return {
    inputSource: { handedness, targetRaySpace: {} },
    pointer: { absolutePosition },
    motionController: { getComponentOfType: () => squeeze },
    move(dx = 0, pressed = true) {
      squeeze.pressed = pressed
      BABYLON.Vector3.TransformCoordinatesFromFloatsToRef(x + dx, -0.4, -1, anchor, absolutePosition)
    },
  }
}

function tick() {
  viewer.tick([left, right], manager)
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as any)
  scene = new BABYLON.Scene(new BABYLON.NullEngine())
  const panel = BABYLON.MeshBuilder.CreatePlane('panel', {}, scene)
  panel.position.set(37, 2, -64)
  panel.rotationQuaternion = BABYLON.Quaternion.RotationYawPitchRoll(Math.PI / 2, 0.2, 0)
  anchor = panel.computeWorldMatrix(true).clone()
  const camera = new BABYLON.FreeCamera('test', BABYLON.Vector3.Zero(), scene)
  viewer = new XRViewer(panel, camera as any)
  art = scene.getMeshByName('xr-artwork')!
  manager = { session: { visibilityState: 'visible' }, currentFrame: { getPose: () => ({}) } }
  left = hand('left', -0.2)
  right = hand('right', 0.2)
})

afterEach(() => {
  scene.getEngine().dispose()
  vi.restoreAllMocks()
})

it('pans in the viewing plane, resizes about the artwork and stays put across hand changes', () => {
  const texture = new BABYLON.DynamicTexture('parcel', { width: 1024, height: 512 }, scene)
  const dispose = vi.spyOn(texture, 'dispose')
  viewer.load(texture)
  viewer.show(true)
  const center = art.position.clone()
  const size = art.scaling.clone()
  expect(size.x / size.y).toBeCloseTo(2)
  left.move()
  right.move()
  tick()
  left.move(-0.2)
  right.move(0.2)
  tick()
  expect(art.scaling.x).toBeCloseTo(size.x * 2)
  expect(art.scaling.y).toBeCloseTo(size.y * 2)
  expect(art.position.equalsWithEpsilon(center, 0.001)).toBe(true)
  left.move(0, false)
  tick()
  expect(art.position.equalsWithEpsilon(center, 0.001)).toBe(true)
  right.move(0.3)
  tick()
  const local = BABYLON.Vector3.TransformCoordinates(art.position, BABYLON.Matrix.Invert(anchor))
  expect(local.x).toBeCloseTo(0.1)
  expect(local.z).toBeCloseTo(0.02)
  viewer.show(false)
  expect(art.isVisible).toBe(false)
  viewer.show(true)
  expect(art.scaling.x).toBeCloseTo(size.x * 2)
  viewer.reset()
  expect(art.scaling.equals(size)).toBe(true)
  expect(art.position.equalsWithEpsilon(center, 0.001)).toBe(true)
  viewer.dispose()
  expect(art.isDisposed()).toBe(true)
  expect(dispose).not.toHaveBeenCalled()
})

it('lets Babylon decode the large NFT as a bitmap on WebGPU', () => {
  const engine = scene.getEngine()
  vi.spyOn(engine, 'isWebGPU', 'get').mockReturnValue(true)
  const create = vi.spyOn(engine, 'createTexture')
  const image = new Image()
  image.src = '/art.jpg'
  viewer.load(image)
  const [url, , , , , , , buffer] = create.mock.calls[0]
  expect(url).toBe(image.src)
  expect(buffer).toBeNull()
})

it('preserves portrait proportions, caps zoom, and drops the grab when tracking pauses', () => {
  viewer.load(new BABYLON.DynamicTexture('portrait', { width: 256, height: 1024 }, scene))
  viewer.show(true)
  const height = art.scaling.y
  left.move()
  right.move()
  tick()
  left.move(-2)
  right.move(2)
  tick()
  expect(art.scaling.y).toBeCloseTo(height * 5)
  expect(art.scaling.y / art.scaling.x).toBeCloseTo(4)
  manager.session.visibilityState = 'hidden'
  tick()
  expect(viewer.held).toBe(false)
  left.move()
  right.move()
  manager.session.visibilityState = 'visible'
  tick()
  expect(art.scaling.y).toBeCloseTo(height * 5)
  manager.currentFrame.getPose = () => null
  tick()
  expect(viewer.held).toBe(false)
  viewer.dispose()
})
