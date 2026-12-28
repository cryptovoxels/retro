import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ndarray from 'ndarray'
import XRBuild from '../src/controls/xr-build'
import { bakeLightmap } from '../src/monoworker/lightmap'
import { getBlockId } from '../common/content/blocks'

const floor = getBlockId(0, 0)
const brick = getBlockId(4, 0)
const target = BABYLON.Vector3.Zero()
let scene: BABYLON.Scene
let build: XRBuild
let parcel: any
let spread = 0

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect() {}, fillText() {}, strokeRect() {} } as any)
  scene = new BABYLON.Scene(new BABYLON.NullEngine())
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
    canEdit: true,
    field,
    voxelMesh: mesh,
    grid: { isOpen: true },
    set: vi.fn((cells: [number, number, number][], value: number) => {
      cells.forEach((cell) => field.set(...cell, value))
      rebuild()
    }),
  }
  spread = 0
  const motionController = { getComponentOfType: () => ({ pressed: !!spread }), pulse: async () => true }
  const left = { motionController, pointer: { absolutePosition: BABYLON.Vector3.Zero() } }
  const right = {
    motionController,
    pointer: {
      get absolutePosition() {
        return new BABYLON.Vector3(spread, 0, 0)
      },
    },
    getWorldPointerRayToRef(ray: BABYLON.Ray) {
      ray.origin.set(0.32, 1.42, -2.2)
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
  vi.stubGlobal('user', { wallet: '0xabc' })
  parcel.featuresList = []
  parcel.createFeature = vi.fn(async (description) => {
    feature.description = description
    return feature
  })
  for (const changed of [false, true]) {
    build.tray.tab = 'my NFTs'
    build.tray.selected = { nft: { owner: '0xabc', permalink: 'https://opensea.io/assets/base/0xabc/1' }, image: { src: '', naturalWidth: 300, naturalHeight: 200 } } as any
    build.menu(false)
    build.trigger(true)
    build.trigger(false)
    await Promise.resolve()
    await Promise.resolve()
    expect(feature.description).toMatchObject({ type: 'nft-image', scale: [1.5, 1, 0], url: 'https://opensea.io/assets/base/0xabc/1' })
    expect(build.tray.tab).toBe('move art')
    if (changed) feature.description.link = 'changed'
    build.undo()
  }
  expect(feature.sendToServer).toHaveBeenCalledTimes(2)
  expect(feature.delete).toHaveBeenCalledTimes(1)
})
