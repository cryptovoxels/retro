import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ndarray from 'ndarray'
import XRBuild from '../src/controls/xr-build'
import { bakeLightmap } from '../src/monoworker/lightmap'
import { getBlockId } from '../common/content/blocks'
import { uploadMedia } from '../common/helpers/upload-media'
import { watchMop } from '../src/controls/mop-wall'
import XROverlay from '../src/controls/webxr'
import { tagSpot } from '../src/monoworker/world'
import { parcelIndex } from '../common/utils'
import { app } from '../web/src/state'

vi.mock('../common/helpers/upload-media', () => ({ uploadMedia: vi.fn() }))
vi.mock('../common/utils', async (load) => ({ ...(await load<object>()), parcelIndex: vi.fn() }))
vi.mock('../src/mono-pool', () => ({ runGrid: (run: any) => run({ tagSpot }), runCompute: () => Promise.reject() }))
vi.mock('../src/init/world-scene', () => ({}))

const floor = getBlockId(0, 0)
const brick = getBlockId(4, 0)
const target = BABYLON.Vector3.Zero()
let scene: BABYLON.Scene
let build: XRBuild
let parcel: any
let spread = 0
let pressure = 0
let controller: BABYLON.Mesh
const hand = BABYLON.Vector3.Zero()

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect() {}, fillText() {}, strokeRect() {} } as any)
  scene = new BABYLON.Scene(new BABYLON.NullEngine())
  scene.activeCamera = new BABYLON.FreeCamera('head', new BABYLON.Vector3(0, 1.6, 0), scene)
  const field = ndarray(new Uint16Array(20 * 12 * 20), [20, 12, 20])
  for (let x = 0; x < 20; x++) for (let z = 0; z < 20; z++) field.set(x, 0, z, floor)
  const mesh = new BABYLON.Mesh('voxelizer/opaque-1', scene)
  const off: [number, number, number] = [-4.75, -0.75, -4.75]
  mesh.position.set(...off)
  mesh.computeWorldMatrix(true)
  function rebuild() {
    const { opaque } = bakeLightmap(field.data, [20, 12, 20], field.stride, field.offset, [], off)
    const data = new BABYLON.VertexData()
    data.positions = opaque.positions
    data.indices = opaque.indices
    data.normals = opaque.normals
    data.applyToMesh(mesh)
  }
  rebuild()
  parcel = {
    id: 1,
    scene,
    featuresActive: true,
    budget: { hasBudgetFor: () => true },
    canEdit: true,
    field,
    voxelMesh: mesh,
    grid: { isOpen: true, patchParcelState: vi.fn() },
    set: vi.fn((cells: [number, number, number][], value: number) => {
      cells.forEach((cell) => field.set(...cell, value))
      rebuild()
    }),
  }
  spread = 0
  hand.set(0.32, 1.42, -2.2)
  pressure = 0
  controller = new BABYLON.Mesh('controller', scene)
  const motionController = { rootMesh: controller, getMainComponent: () => ({ value: pressure }), getComponentOfType: () => ({ pressed: !!spread }), pulse: async () => true }
  const left = { motionController, pointer: new BABYLON.TransformNode('left', scene) }
  const right = {
    motionController,
    pointer: Object.defineProperty(new BABYLON.TransformNode('pointer', scene), 'absolutePosition', { get: () => new BABYLON.Vector3(spread, 0, 0) }),
    getWorldPointerRayToRef(ray: BABYLON.Ray) {
      ray.origin.copyFrom(hand)
      ray.direction.copyFrom(target).subtractInPlace(ray.origin).normalize()
    },
  }
  build = new XRBuild(scene, parcel, left as any, right as any)
  build.menu(false)
})

afterEach(() => {
  build?.dispose()
  scene.getEngine().dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('opens the tray a meter ahead and only recenters on reopen', () => {
  const camera = scene.activeCamera as BABYLON.FreeCamera
  const { mesh } = build.tray
  const front = new BABYLON.Vector3(0, 1.6, 1)
  expect(mesh.position.equalsWithEpsilon(front)).toBe(true)
  build.menu(true)
  camera.rotation.y = Math.PI / 2
  spread = 0.5
  build.tick()
  expect(mesh.position.equalsWithEpsilon(front)).toBe(true)
  build.menu(false)
  build.menu(true)
  expect(mesh.position.equalsWithEpsilon(new BABYLON.Vector3(1, 1.6, 0))).toBe(true)
  expect(camera.getForwardRay().intersectsMesh(mesh).distance).toBeCloseTo(1)
})

function pillar(x: number) {
  target.set(x, 0.25, 2)
  build.trigger(true)
  target.y = 2.25
  build.tick()
  build.trigger(false)
}

it('builds two posts and a beam against the sky, then undoes only unchanged bricks', () => {
  pillar(-1)
  pillar(1)
  target.set(-0.75, 2.5, 2)
  build.trigger(true)
  target.set(0.25, 2.55, 2)
  build.tick()
  build.trigger(false)
  expect(parcel.set.mock.calls.map(([cells]: any) => cells.length)).toEqual([5, 5, 3])
  expect(parcel.set).toHaveBeenLastCalledWith(
    [
      [8, 5, 13],
      [9, 5, 13],
      [10, 5, 13],
    ],
    brick,
  )
  parcel.field.set(9, 5, 13, floor)
  build.undo()
  expect(parcel.set).toHaveBeenLastCalledWith(
    [
      [8, 5, 13],
      [10, 5, 13],
    ],
    0,
  )
  expect(parcel.field.get(7, 5, 13)).toBe(brick)
})

it('locks the first direction, stops at an occupied block and cancels on grip', () => {
  target.set(-1, 0.25, 2)
  build.trigger(true)
  target.y = 1
  build.tick()
  target.x = 2
  target.y = 4
  parcel.field.set(7, 3, 13, brick)
  build.tick()
  build.trigger(false)
  expect(parcel.set).toHaveBeenCalledWith(
    [
      [7, 1, 13],
      [7, 2, 13],
    ],
    brick,
  )
  target.set(1, 0.25, 2)
  build.trigger(true)
  build.grip()
  build.trigger(false)
  expect(parcel.set).toHaveBeenCalledTimes(1)
})

it('can extend a new side face before the parcel mesh catches up', () => {
  parcel.set.mockImplementation((cells: [number, number, number][], value: number) => {
    for (const cell of cells) parcel.field.set(...cell, value)
  })
  pillar(-1)
  const placed = () => scene.meshes.filter((m) => m.name === 'build-placed')
  for (const x of [-0.75, -0.25]) {
    target.set(x, 2.5, 2)
    build.trigger(true)
    build.trigger(false)
  }
  expect(parcel.set).toHaveBeenLastCalledWith([[9, 5, 13]], brick)
  expect(placed()).toHaveLength(7)
  build.undo()
  expect(placed()).toHaveLength(6)
  parcel.voxelMesh = parcel.voxelMesh.clone('rebuilt')
  build.tick()
  expect(placed()).toHaveLength(0)
})

it('samples an existing material and refuses stale, unauthorized or disconnected placements', () => {
  target.set(0, 0.25, 2)
  build.tick()
  build.grip()
  expect(build.tray.block).toBe(floor)
  build.trigger(true)
  parcel.field.set(9, 1, 13, brick)
  build.trigger(false)
  parcel.canEdit = false
  pillar(1)
  parcel.canEdit = true
  parcel.grid.isOpen = false
  pillar(1)
  expect(parcel.set).not.toHaveBeenCalled()
})

function artwork(type = 'image') {
  const wall = BABYLON.MeshBuilder.CreateBox('wall', { width: 10, height: 6, depth: 0.5 }, scene)
  wall.position.set(0, 1.5, 2.25)
  wall.computeWorldMatrix(true)
  const mesh = BABYLON.MeshBuilder.CreatePlane('picture', { width: 2, height: 1 }, scene)
  mesh.position.set(0, 1.5, 1.99)
  mesh.computeWorldMatrix(true)
  const feature: any = {
    type,
    mesh,
    description: { type, url: 'keep', link: 'retain', position: [-1, 1.5, 2], rotation: [0, 0, 0], scale: [2, 1, 0] },
    position: new BABYLON.Vector3(-1, 1.5, 2),
    rotation: BABYLON.Vector3.Zero(),
    scale: new BABYLON.Vector3(2, 1, 0),
    set: vi.fn((p) => Object.assign(feature.description, p)),
    sendToServer: vi.fn(),
    delete: vi.fn(),
  }
  Object.assign(parcel, {
    voxelMesh: wall,
    featuresList: [feature],
    transform: { position: new BABYLON.Vector3(1, 0, 0) },
    syncWorldBounds() {},
    featureBounds: new BABYLON.BoundingBox(new BABYLON.Vector3(-5, -1, -5), new BABYLON.Vector3(5, 5, 5)),
  })
  build.tray.tab = 'move art'
  target.set(0, 1.5, 2)
  return feature
}

function spots() {
  const box = { x1: 10, x2: 14, z1: 20, z2: 28, y1: 3 }
  vi.mocked(parcelIndex).mockResolvedValue({
    success: true,
    parcels: [
      { ...box, id: 1, sandbox: true },
      { ...box, id: 2, sandbox: true },
      { ...box, id: 3, owner: '0xABC' },
      { ...box, id: 4, parcel_users: [{ role: 'contributor', owner: '0xabc' }] },
      { ...box, id: 5, parcel_users: [{ role: 'excluded', owner: '0xabc' }] },
      { ...box, id: 6, owner: 'someone else' },
    ],
  } as any)
}

it('cycles through editable spots before repeating and only offers guests other sandboxes', async () => {
  spots()
  expect(await tagSpot(null, 1, new Set())).toMatchObject({ id: 2 })
  expect(await tagSpot('0xabc', 1, new Set([2, 3]))).toMatchObject({ id: 4 })
  expect(await tagSpot('0xabc', 1, new Set([2, 4]))).toMatchObject({ id: 3 })
  expect(await tagSpot(null, 1, new Set([2]))).toMatchObject({ id: 2, reset: true })
})

it('stays put without saving or clearing ink when there is nowhere else to paint', async () => {
  vi.mocked(parcelIndex).mockResolvedValue({ success: true, parcels: [] })
  vi.mocked(uploadMedia).mockClear()
  startMop()
  build.tick()
  pressure = 1
  build.tick()
  pressure = 0
  expect(await build.tagRun(new Set())).toBeUndefined()
  expect(build.tick()).toBe('no other spots to paint')
  expect(vi.mocked(uploadMedia)).not.toHaveBeenCalled()
  expect((build as any).mop.marked).toBe(true)
})

it.each(['mop', 'roller'] as const)('Tag Run waits for the destination before re-equipping the %s', async (tab) => {
  spots()
  startMop()
  build.tray.tab = tab
  build.tick()
  const sticker = scene.getMeshByName('tag-run')!
  expect(sticker.parent?.name).toBe('left')
  expect((sticker.material as BABYLON.StandardMaterial).diffuseTexture?.hasAlpha).toBe(true)
  build.menu(true)
  expect(sticker.isEnabled()).toBe(false)
  expect(await build.tagRun(new Set())).toBeUndefined()
  build.menu(false)
  expect(build.tick()).toBe('')
  expect(sticker.isEnabled()).toBe(true)
  expect(build.tap()).toBeUndefined()
  const left = (build as any).left
  const right = (build as any).right
  right.inputSource = { handedness: 'right' }
  const grid = { currentParcel: vi.fn(() => parcel), isOpen: true, openWorldReady: true }
  const xr: any = new XROverlay(scene, document.createElement('canvas'), { grid } as any)
  xr.build = build
  xr.entered = true
  xr.webXR = { baseExperience: { state: BABYLON.WebXRState.IN_XR }, input: { controllers: [right] } }
  vi.spyOn(build, 'tracked').mockReturnValue(true)
  const teleport = vi.fn()
  vi.stubGlobal('persona', { teleport })
  vi.stubGlobal('user', { wallet: null })
  hand.copyFrom(sticker.absolutePosition)
  build.tick()
  const tap = build.tap()
  expect(tap).toBe(left)
  expect(build.tap()).toBeUndefined()
  await Promise.all([xr.tagRun(tap), xr.tagRun(left)])
  expect(teleport).toHaveBeenCalledTimes(1)
  expect(teleport.mock.calls[0][0].position.asArray()).toEqual([12, 5.5, 24])
  expect(sticker.isDisposed()).toBe(true)
  xr.resumePaint(Date.now())
  expect(xr.build).toBeUndefined()
  const next = { ...parcel, id: 2, canEdit: false }
  grid.currentParcel.mockReturnValue(next)
  xr.resumePaint(Date.now())
  expect(xr.build).toBeUndefined()
  next.canEdit = true
  xr.resumePaint(Date.now())
  build = xr.build
  expect(build.parcel).toBe(next)
  expect(build.tray.tab).toBe(tab)
  expect(build.tray.active).toBe(true)
  expect(build.tray.mesh.isEnabled()).toBe(false)
  build.tick()
  expect(scene.getMeshByName('tag-run')?.isEnabled()).toBe(true)
  expect(build.tap()).toBeUndefined()
})

it('ignores wrist contact while painting and requires a new tap', () => {
  startMop()
  build.tick()
  build.tap()
  const sticker = scene.getMeshByName('tag-run')!
  hand.copyFrom(sticker.absolutePosition)
  pressure = 1
  build.tick()
  expect(build.tap()).toBeUndefined()
  pressure = 0
  build.tick()
  expect(build.tap()).toBeUndefined()
  hand.z += 0.15
  build.tick()
  build.tap()
  hand.z -= 0.15
  build.tick()
  expect(build.tap()).toBeDefined()
})

it('keeps the tag on a failed jump and saves it before leaving on retry', async () => {
  spots()
  vi.stubGlobal('user', { wallet: '0xabc' })
  const { feature } = startMop()
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['ink'])))
  vi.mocked(uploadMedia).mockResolvedValueOnce({ success: false, error: 'offline' }).mockResolvedValueOnce({ success: true, location: 'ugc://tag.png' })
  parcel.createFeature = vi.fn(async () => feature)
  build.tick()
  pressure = 1
  build.tick()
  pressure = 0
  expect(await build.tagRun(new Set())).toBeUndefined()
  expect((build as any).mop.marked).toBe(true)
  expect(await build.tagRun(new Set())).toMatchObject({ tab: 'mop' })
  expect(feature.sendToServer).toHaveBeenCalledTimes(1)
  expect((build as any).mop.marked).toBe(false)
})

function startMop() {
  const feature = artwork()
  const strokes: number[][] = []
  const ctx = {
    createLinearGradient: () => ({ addColorStop() {} }),
    setTransform() {},
    resetTransform() {},
    arc() {},
    fill() {},
    drawImage() {},
    getImageData: () => ({ data: new Uint8ClampedArray(128 * 128 * 4).fill(255) }),
    fillRect() {},
    strokeRect() {},
    fillText() {},
    clearRect: vi.fn(),
    beginPath() {},
    stroke() {},
    moveTo(x: number, y: number) {
      strokes.push([x, y, this.globalAlpha])
    },
    lineTo(x: number, y: number) {
      strokes[strokes.length - 1].push(x, y)
    },
    globalAlpha: 1,
  }
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(ctx as any)
  vi.spyOn(scene.getEngine(), 'getDeltaTime').mockReturnValue(10)
  build.tray.tab = 'mop'
  hand.set(0, 1.5, 1.88)
  return { strokes, feature }
}

it.each(['mop', 'roller'])('equips the %s on click and waits for a fresh trigger press to paint', (tool) => {
  startMop()
  build.tray.tab = 'blocks'
  build.menu(true)
  hand.set(0.2, 1.1, 0.25)
  target.copyFrom(build.tray.mesh.position).addInPlaceFromFloats(tool === 'mop' ? 0.104 : 0.208, 0.13, 0)
  pressure = 1
  build.trigger(true)
  expect(build.tray.tab).toBe(tool)
  expect(build.tray.mesh.isEnabled()).toBe(false)
  hand.set(0, 1.5, 1.88)
  target.set(0, 1.5, 2)
  build.tick()
  expect((build as any).mop.marked).toBe(false)
  pressure = 0
  build.tick()
  pressure = 1
  build.tick()
  expect((build as any).mop.marked).toBe(true)
  build.menu(true)
  hand.set(0.2, 1.1, 0.25)
  target.copyFrom(build.tray.mesh.position).addInPlaceFromFloats(-0.13, -0.13, 0)
  build.trigger(true)
  expect(build.tray.mesh.isEnabled()).toBe(true)
})

it.each(['mop', 'roller'] as const)('swaps the %s for the Womp stick without losing or painting on the tag', (tab) => {
  const { strokes } = startMop()
  vi.spyOn(app, 'signedIn', 'get').mockReturnValue(true)
  const grid = { currentParcel: () => parcel, openWorldReady: true }
  const xr: any = new XROverlay(scene, document.createElement('canvas'), { grid, persona: { position: hand }, body: { position: BABYLON.Vector3.Zero() } } as any)
  const { left, right } = build as any
  right.inputSource = { handedness: 'right' }
  left.inputSource = { handedness: 'left' }
  Object.assign(scene.activeCamera!, { _xrSessionManager: {} })
  xr.webXR = {
    baseExperience: { state: BABYLON.WebXRState.IN_XR, camera: scene.activeCamera },
    input: { controllers: [left, right] },
    pointerSelection: { detach() {}, attach() {} },
  }
  xr.build = build
  xr.entered = true
  vi.spyOn(build, 'tracked').mockReturnValue(true)
  build.tray.tab = tab
  build.menu(true)
  xr.equip()
  expect(xr.womp).toBeUndefined()
  build.menu(false)
  xr.tick()
  pressure = 1
  xr.tick()
  const ink = scene.getMeshByName('mop-ink')!
  const tool = scene.getMeshByName(tab)!
  const count = strokes.length
  xr.equip()
  xr.tick()
  expect(scene.getMeshByName('womp-hop')).toBeNull()
  expect(scene.getMeshByName('tag-run')!.isEnabled()).toBe(false)
  expect(tool.isVisible && tool.isEnabled()).toBe(false)
  expect(ink.isVisible).toBe(true)
  const preview = scene.getTextureByName('womp') as BABYLON.RenderTargetTexture
  expect(preview.getCustomRenderList!(0, null, 0)?.includes(ink)).toBe(true)
  xr.stow()
  xr.tick()
  expect(build.paintTool).toBe(tab)
  expect(tool.isVisible && tool.isEnabled()).toBe(true)
  expect((build as any).mop.marked).toBe(true)
  expect(strokes).toHaveLength(count)
  expect((build as any).mop.x).toBe(-1)
  pressure = 0
  xr.tick()
  pressure = 1
  xr.tick()
  expect((build as any).mop.x).toBeGreaterThanOrEqual(0)
})

it('writes only on contact, keeps ink running after lift and restores the controller', () => {
  const { strokes } = startMop()
  pressure = 1
  build.menu(false)
  build.tick()
  expect(controller.isEnabled()).toBe(false)
  expect(strokes).toHaveLength(0)
  pressure = 0
  build.tick()
  pressure = 0.2
  hand.z = 0.48
  build.tick()
  expect(strokes).toHaveLength(0)
  const plane = scene.getMeshByName('mop-ink')!
  expect(plane.isVisible).toBe(false)
  hand.z = 0.51
  build.tick()
  expect(plane.position.z).toBeCloseTo(2)
  pressure = 1
  build.tick()
  expect(strokes[1][2]).toBeGreaterThan(strokes[0][2])
  target.x = hand.x = 0.5
  build.tick()
  expect(strokes[2]).toMatchObject([512, 512, expect.any(Number), 768, 512])
  pressure = 0
  build.tick()
  strokes.length = 0
  target.x = hand.x = -0.5
  pressure = 1
  for (let i = 0; i < 25; i++) build.tick()
  expect(strokes[0][0]).toBe(256)
  hand.z = 0.26
  strokes.length = 0
  build.tick()
  const drips = strokes.length
  expect(drips).toBeGreaterThan(0)
  expect(strokes[0][4]).toBeGreaterThan(strokes[0][1])
  build.undo()
  build.tick()
  expect(plane.isVisible).toBe(false)
  expect(strokes).toHaveLength(drips)
  build.menu(true)
  expect(controller.isEnabled()).toBe(true)
  expect(parcel.set).not.toHaveBeenCalled()
})

it.each([-1, 1])('extends a wet stroke across the wall in direction %i without moving earlier ink', (side) => {
  const { strokes } = startMop()
  build.tick()
  pressure = 0.5
  for (let i = 0; i < 40; i++) build.tick()
  pressure = 0
  strokes.length = 0
  build.tick()
  expect(strokes.length).toBeGreaterThan(0)
  const run = strokes[strokes.length - 1][0]
  pressure = 0.1
  target.x = hand.x = side * 0.9
  build.tick()
  strokes.length = 0
  target.x = hand.x = side * 1.1
  build.tick()
  const plane = scene.getMeshByName('mop-ink')!
  expect(plane.scaling.x).toBe(4)
  expect(plane.position.x).toBeCloseTo(side)
  expect(strokes[0][0]).toBeCloseTo((2 - side * 0.1) * 512)
  expect(strokes[0][3]).toBeCloseTo((2 + side * 0.1) * 512)
  expect(strokes[strokes.length - 1][0]).toBeCloseTo(run + (side < 0 ? 1024 : 0), 0)
  target.x = hand.x = side * 2.5
  build.tick()
  const { pose } = (build as any).mop.image()
  expect(pose[0]).toBeCloseTo(side * 1.25 - 1)
  expect(pose[4]).toBeCloseTo(2.5 + 48 / 512)
  build.undo()
  expect(plane.scaling.x).toBe(2)
})

it.each([
  ['mop', 0.12],
  ['roller', 0.42],
] as const)('gives the %s extra reach only during a stroke', (tool, rest) => {
  const reach = 1.5
  startMop()
  build.tray.tab = tool
  const tip = (distance: number) => {
    hand.z = 2 - distance
    build.tick()
    const mesh = scene.getMeshByName(tool === 'roller' ? 'sleeve' : 'mop')!
    mesh.computeWorldMatrix(true)
    return mesh.getBoundingInfo().boundingBox.maximumWorld.z
  }
  expect(tip(2)).toBeCloseTo(rest)
  pressure = 1
  expect(tip(reach + 0.1)).toBeCloseTo((rest + reach) / 2)
  expect((build as any).mop.marked).toBe(false)
  expect(tip(reach)).toBeCloseTo(reach)
  expect((build as any).mop.marked).toBe(true)
  expect(tip(reach - 0.06)).toBeCloseTo(reach - 0.06)
  pressure = 0.02
  expect(tip(reach + 0.15)).toBeCloseTo(reach + 0.15)
  expect((build as any).mop.x).toBeGreaterThanOrEqual(0)
  const trigger = vi.spyOn((build as any).right.motionController, 'getMainComponent')
  trigger.mockReturnValueOnce({ pressed: true, value: 0 })
  expect(tip(reach + 0.15)).toBeCloseTo(reach + 0.15)
  expect((build as any).mop.x).toBeGreaterThanOrEqual(0)
  pressure = 0
  expect(tip(reach + 0.1)).toBeCloseTo((rest + reach) / 2)
  expect((build as any).mop.x).toBe(-1)
  pressure = 1
  tip(reach)
  expect(tip(2)).toBeCloseTo(rest)
  expect((build as any).mop.x).toBe(-1)
})

it.each(['mop', 'roller'] as const)('keeps a fast %s pass connected across a brief miss', (tool) => {
  const { strokes } = startMop()
  build.tray.tab = tool
  const pulse = vi.spyOn((build as any).right.motionController, 'pulse')
  build.tick()
  pressure = 1
  build.tick()
  target.z = 0
  build.tick()
  target.z = 2
  target.y = hand.y = 1.7
  build.tick()
  expect(pulse).toHaveBeenCalledTimes(1)
  if (tool === 'mop') {
    expect(strokes[1][1]).toBe(512)
    expect(strokes[1][2]).toBe(1)
    expect(strokes[1][4]).toBeCloseTo(0.8 * 512)
  }
  target.z = 0
  build.tick()
  target.z = 2
  target.y = hand.y = 1
  build.tick()
  expect(pulse).toHaveBeenCalledTimes(2)
  target.z = 0
  for (let i = 0; i < 6; i++) build.tick()
  target.z = 2
  build.tick()
  expect(pulse).toHaveBeenCalledTimes(3)
})

it.each([0.2, 1])('feeds drips on a fast vertical pass only under a hard squeeze (%s)', (flow) => {
  const { strokes } = startMop()
  build.tick()
  pressure = flow
  build.tick()
  target.y = hand.y = 1.95
  build.tick()
  expect(strokes[1][2] === 1).toBe(flow === 1)
  pressure = 0
  strokes.length = 0
  build.tick()
  expect(strokes.length > 0).toBe(flow === 1)
})

it('rolls over a wall in coats, then writes on the same draft', () => {
  const { strokes } = startMop()
  build.tray.tab = 'roller'
  hand.z = 1.36
  build.tick()
  const ctx = document.createElement('canvas').getContext('2d')!
  const stamps = vi.spyOn(ctx, 'setTransform')
  pressure = 1
  build.tick()
  const mop = (build as any).mop
  expect(mop.marked).toBe(true)
  expect(mop.image().pose[4]).toBeGreaterThanOrEqual(0.4)
  stamps.mockClear()
  build.tick()
  expect(parcel.grid.patchParcelState.mock.calls[0][1].__mop.buff).toBe(true)
  expect(stamps).not.toHaveBeenCalled()
  target.y = hand.y = 1.8
  build.tick()
  expect(stamps).toHaveBeenCalled()
  expect(strokes).toHaveLength(0)
  const height = mop.image().pose[5]
  build.menu(true)
  expect(scene.getMeshByName('sleeve')!.isEnabled()).toBe(false)
  build.tray.tab = 'mop'
  build.menu(false)
  pressure = 0
  hand.z = 2 - 0.003 - 1.5
  build.tick()
  pressure = 0.2 // Keep drips out of the tip contact check.
  build.tick()
  expect(strokes).toHaveLength(1)
  // At 45 degrees the edge of the felt touches before the center.
  target.x = 1.7 / Math.SQRT2 + 0.01
  hand.z = 2 - target.x
  build.tick()
  expect(strokes[1][3]).toBeCloseTo(512 + (1.7 * 512) / Math.SQRT2)
  const count = strokes.length
  hand.z -= 0.01
  target.x += 0.01
  build.tick()
  expect(strokes).toHaveLength(count)
  expect(mop.image().pose[5]).toBe(height)
  expect(mop.buff).toBe(true)
  build.undo()
  expect(mop.marked).toBe(false)
  expect(mop.buff).toBe(false)
})

it('keeps the ink on upload failure, then saves one cropped transparent wall image and clears the preview', async () => {
  vi.stubGlobal('user', { wallet: '0xabc' })
  const { feature } = startMop()
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['ink'], { type: 'image/png' })))
  vi.mocked(uploadMedia).mockResolvedValueOnce({ success: false, error: 'offline' }).mockResolvedValue({ success: true, location: 'ugc://tag.png' })
  parcel.createFeature = vi.fn(async () => feature)
  build.tick()
  pressure = 1
  build.tick()
  target.x = hand.x = 0.5
  build.tick()
  pressure = 0
  build.tick()
  build.menu(true)
  vi.spyOn(build.tray, 'aim').mockReturnValue(1)
  vi.spyOn(build.tray, 'save', 'get').mockReturnValue(true)
  build.trigger(true)
  await vi.waitFor(() => expect(build.tray.tag).toContain('retry'))
  expect(uploadMedia).toHaveBeenCalledWith(expect.objectContaining({ name: expect.stringMatching(/^tag-\d+x\d+\.png$/), type: 'image/png' }), 'parcel-content', true)
  expect(parcel.createFeature).not.toHaveBeenCalled()
  build.trigger(true)
  build.trigger(true)
  await vi.waitFor(() => expect(feature.sendToServer).toHaveBeenCalledTimes(1))
  expect(parcel.createFeature).toHaveBeenCalledTimes(1)
  expect(parcel.createFeature).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'image',
      url: 'ugc://tag.png',
      transparent: true,
      stretch: true,
      wrapMode: 'Clamp',
      blendMode: 'Combine',
      position: [-0.75, 1.5, expect.closeTo(1.997)],
      scale: [304 / 512, 48 / 512, 0],
    }),
  )
  expect(parcel.grid.patchParcelState).toHaveBeenLastCalledWith(1, { __mop: { ink: '' } })
})

it('shows a live ink mask without a feature and expires a lost connection', () => {
  vi.useFakeTimers()
  try {
    startMop()
    build.tick()
    pressure = 1
    build.tick()
    build.tick()
    const data = parcel.grid.patchParcelState.mock.calls[0][1].__mop
    const pixels = new Uint8ClampedArray(128 * 128 * 4)
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ createImageData: () => ({ data: pixels }), putImageData() {} } as any)
    parcel.transform = new BABYLON.TransformNode('parcel', scene)
    watchMop(parcel, { ...data, sender: 'writer' })
    const preview = scene.meshes.find((mesh) => mesh.parent === parcel.transform)!
    expect(preview.isPickable).toBe(false)
    expect(pixels[3]).toBe(255)
    vi.advanceTimersByTime(13000)
    expect(preview.isDisposed()).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

it.each(['image', 'nft-image'])('moves and resizes a %s without writing until release, then undoes', async (type) => {
  const feature = artwork(type)
  build.trigger(true)
  expect(feature.mesh.isVisible).toBe(false)
  target.x = 1.5
  build.tick()
  spread = 0.3
  build.tick()
  spread = 0.6
  target.x = 3
  build.tick()
  expect(feature.set).not.toHaveBeenCalled()
  build.trigger(false)
  await Promise.resolve()
  expect(feature.mesh.isVisible).toBe(true)
  expect(feature.description.position[0]).toBeCloseTo(0.5)
  expect(feature.description.scale).toEqual([4, 2, 0])
  expect(feature.set).toHaveBeenCalledTimes(1)
  build.undo()
  expect(feature.description).toMatchObject({ position: [-1, 1.5, 2], scale: [2, 1, 0], link: 'retain', url: 'keep' })
})

it('restores a grab on cancel, stale state, loss of access or out-of-bounds release', async () => {
  const feature = artwork()
  for (const failure of ['cancel', 'stale', 'access', 'bounds']) {
    target.x = 0
    build.trigger(true)
    expect(build.holding).toBe(true)
    target.x = failure === 'bounds' ? 4.8 : 1.5
    build.tick()
    if (failure === 'cancel') build.undo()
    if (failure === 'stale') feature.description.url = 'changed'
    if (failure === 'access') parcel.canEdit = false
    build.trigger(false)
    await Promise.resolve()
    parcel.canEdit = true
    expect(feature.mesh.isVisible).toBe(true)
    expect(feature.set).not.toHaveBeenCalled()
  }
})

it('creates one NFT with the selected permalink and undoes only unchanged art', async () => {
  const feature = artwork('nft-image')
  const drawImage = vi.fn()
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ drawImage } as any)
  feature.mesh = null
  feature.renderImage = vi.fn()
  vi.stubGlobal('user', { wallet: '0xabc' })
  parcel.featuresList = []
  parcel.createFeature = vi.fn(async (description) => {
    feature.description = description
    return feature
  })
  for (const changed of [false, true]) {
    build.tray.tab = 'my NFTs'
    build.tray.selected = { nft: { owner: '0xabc', permalink: 'https://opensea.io/assets/base/0xabc/1' }, image: { src: '', naturalWidth: 300, naturalHeight: 200 } } as any
    const image = build.tray.selected!.image
    build.menu(false)
    const preview = (scene.getMeshByName('build-art')!.material as BABYLON.StandardMaterial).emissiveTexture
    expect(drawImage).toHaveBeenLastCalledWith(image, 0, 0, 300, 200)
    build.trigger(true)
    build.trigger(false)
    await Promise.resolve()
    await Promise.resolve()
    expect(feature.renderImage).toHaveBeenLastCalledWith(preview)
    expect(feature.description).toMatchObject({ type: 'nft-image', scale: [1.5, 1, 0], stretch: true, url: 'https://opensea.io/assets/base/0xabc/1' })
    expect(build.tray.tab).toBe('move art')
    if (changed) feature.description.link = 'changed'
    build.undo()
  }
  expect(feature.sendToServer).toHaveBeenCalledTimes(2)
  expect(feature.delete).toHaveBeenCalledTimes(1)
})
