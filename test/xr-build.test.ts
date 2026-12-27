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
  const right = {
    getWorldPointerRayToRef(ray: BABYLON.Ray) {
      ray.origin.set(0.32, 1.42, -2.2)
      ray.direction.copyFrom(target).subtractInPlace(ray.origin).normalize()
    },
  }
  build = new XRBuild(scene, parcel, {} as any, right as any)
  build.menu(false)
})

afterEach(() => {
  build?.dispose()
  scene.getEngine().dispose()
  vi.restoreAllMocks()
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
