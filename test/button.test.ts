import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Button from '../src/features/button'
import Controls from '../src/controls/controls'
import Dpad from '../src/controls/mobile/dpad'
import PlayerCamera from '../src/controls/utils/player-camera'

vi.mock('../src/avatar', () => ({ default: class {} }))
vi.mock('../src/parcel', () => ({ default: class {} }))
vi.mock('../src/ui/features', () => ({ FeatureEditor: class {} }))
vi.mock('../web/src/components/editor', () => ({}))
vi.mock('../web/src/state', () => ({}))
vi.mock('../src/init/world-scene', () => ({}))
vi.mock('../src/tools/gizmos', () => ({}))

class TestControls extends Controls {
  createCamera() {
    return new PlayerCamera('camera', BABYLON.Vector3.Zero(), this.scene)
  }
  addControls() {}
}

const scale = vi.fn()
const canvas = document.createElement('canvas')
let controls: TestControls
let scene: BABYLON.Scene
let button: Button
const ctx = {
  beginPath() {},
  moveTo() {},
  lineTo() {},
  closePath() {},
  stroke() {},
  fillRect() {},
  fillText() {},
  save() {},
  restore() {},
  translate() {},
  scale,
  measureText: () => ({ width: 360, actualBoundingBoxAscent: 38, actualBoundingBoxDescent: 2 }),
}

beforeEach(async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as any)
  scene = new BABYLON.Scene(new BABYLON.NullEngine())
  controls = new TestControls(scene, canvas)
  vi.stubGlobal('connector', { controls })
  const transform = new BABYLON.TransformNode('parcel', scene)
  const parcel = { transform, featureRoot: transform, behaviours: { dispatch: vi.fn() } }
  button = new Button(scene, parcel as any, 'watch', {
    type: 'button',
    label: 'WATCH CLIP',
    scale: [0.695, 0.472, 0.375],
    rotation: [-Math.PI / 2, 0, 0],
    position: [0, 0, 3],
    link: 'https://www.nba.com/watch/video/payton-to-kemp',
  } as any)
  await button.generate()
})

afterEach(() => {
  scene.getEngine().dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps letters and arrow square through edits without repainting on moves', () => {
  expect(scale).toHaveBeenLastCalledWith(expect.closeTo(0.375 / 0.695), 1)
  scale.mockClear()
  button.update({ position: [0, 0, 4] })
  expect(scale).not.toHaveBeenCalled()
  button.update({ scale: [0.25, 0.5, 0.5] })
  expect(scale).toHaveBeenCalledWith(1, 0.5)
})

it('highlights under the cursor, clears behind a wall and skips picks off target', () => {
  const mesh = button.mesh!
  mesh.computeWorldMatrix(true)
  controls.camera.position.y = mesh.position.y
  const engine = scene.getEngine()
  scene.pointerX = engine.getRenderWidth() / 2
  scene.pointerY = engine.getRenderHeight() / 2
  vi.spyOn(canvas, 'matches').mockReturnValue(true)
  const pick = vi.spyOn(scene, 'pick')
  const clock = vi.spyOn(performance, 'now')
  const hover = (time: number) => {
    clock.mockReturnValue(time)
    ;(controls as any).updateReticule()
  }
  hover(100)
  expect(mesh.renderOverlay).toBe(true)
  const wall = BABYLON.MeshBuilder.CreateBox('wall', {}, scene)
  wall.position.z = 1.5
  wall.computeWorldMatrix(true)
  hover(200)
  expect(mesh.renderOverlay).toBe(false)
  scene.pointerX = 1
  hover(300)
  expect(pick).toHaveBeenCalledTimes(2)
})

it('releases on pointer cancellation without a click', () => {
  const hit = { pickedMesh: button.mesh, distance: 3 }
  const click = vi.spyOn(button, 'onClick')
  controls.featureClickHandler({ type: BABYLON.PointerEventTypes.POINTERDOWN, event: { button: 0, pointerId: 1 }, pickInfo: hit } as any)
  canvas.dispatchEvent(new Event('pointercancel'))
  expect(button.mesh!.renderOverlay).toBe(false)
  expect(click).not.toHaveBeenCalled()
})

it('clicks on a walking-side tap but never on a drag or cancel', () => {
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      pointerId = 1
      pointerType = 'touch'
    },
  )
  document.body.appendChild(canvas)
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 400, 300))
  vi.spyOn(canvas, 'clientWidth', 'get').mockReturnValue(400)
  const click = vi.fn()
  const item = Object.assign(BABYLON.MeshBuilder.CreateBox('item', {}, scene), { cvOnLeftClick: click })
  const hit = Object.assign(new BABYLON.PickingInfo(), { hit: true, pickedMesh: item, distance: 3 })
  const pick = vi.spyOn(controls, 'pickAtView').mockReturnValue(hit)
  const jump = vi.spyOn(controls, 'jump').mockImplementation(() => {})
  new Dpad(controls as any, canvas).mount()
  const send = (type: string, clientX = 60) => canvas.dispatchEvent(new PointerEvent(type, { clientX, clientY: 90 }))
  send('pointerdown')
  send('pointermove', 62)
  expect(controls.direction.x).toBe(0)
  send('pointerup')
  expect(pick).toHaveBeenCalledWith(50, 70)
  expect(click).toHaveBeenCalledOnce()
  send('pointerdown')
  send('pointermove', 100)
  expect(controls.direction.x).toBeGreaterThan(0)
  send('pointerup')
  expect(controls.direction.x).toBe(0)
  send('pointerdown')
  send('pointercancel')
  expect(click).toHaveBeenCalledOnce()
  expect(jump).not.toHaveBeenCalled()
  canvas.remove()
})

it('clicks once per XR trigger release on the same item', () => {
  const hit = { pickedMesh: button.mesh, distance: 3 }
  const click = vi.spyOn(button, 'onClickLink').mockImplementation(() => {})
  const { POINTERDOWN, POINTERUP } = BABYLON.PointerEventTypes
  const send = (type: number, pointerId: number, pickInfo: any = hit) => controls.featureClickHandler({ type, event: { button: 0, pointerId, pointerType: 'xr' }, pickInfo } as any)
  send(POINTERDOWN, 1)
  send(POINTERDOWN, 2)
  send(POINTERUP, 1, null)
  expect(click).not.toHaveBeenCalled()
  send(POINTERUP, 2)
  send(POINTERUP, 2)
  expect(click).toHaveBeenCalledOnce()
})

it('holds a button down until release, then clicks once and clears the highlight', () => {
  const mesh = button.mesh!
  const hit = { pickedMesh: mesh, distance: 3 }
  const send = (type: number) => controls.featureClickHandler({ type, event: { button: 0, pointerId: 1 }, pickInfo: hit } as any)
  const { POINTERDOWN, POINTERPICK, POINTERUP } = BABYLON.PointerEventTypes
  const click = vi.spyOn(button, 'onClickLink').mockImplementation(() => {})
  send(POINTERDOWN)
  expect(mesh.scaling.y).toBeCloseTo(0.472 * 0.7)
  expect(mesh.renderOverlay).toBe(true)
  expect(click).not.toHaveBeenCalled()
  send(POINTERPICK)
  send(POINTERUP)
  expect(click).toHaveBeenCalledOnce()
  expect(mesh.renderOverlay).toBe(false)
  expect(scene.getAllAnimatablesByTarget(mesh)).toHaveLength(1)
})
