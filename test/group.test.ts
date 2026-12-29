import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import UserInterface from '../src/user-interface'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import Group from '../src/features/group'
import Cube from '../src/features/cube'
import FeatureTool from '../src/tools/feature'
import Grid from '../src/grid'
import EditPane from '../src/ui/overlay/edit-pane'
import { canGroup, checkedFeatures, nearestEditableParcel, selectedFeature } from '../src/store'
import { initPhysics, physics, stepPhysics } from '../src/physics/world'

vi.mock('../web/src/helpers/coords-nav', () => ({}))
vi.mock('../src/ui/interact/chat', () => ({}))
vi.mock('../src/ui/overlay/build-tab/build-tab', () => ({}))
vi.mock('../src/ui/overlay/debug-tools', () => ({}))
vi.mock('../src/ui/features', () => ({ FeatureEditor: class {} }))
vi.mock('../web/src/components/editor', () => ({}))
vi.mock('../web/src/state', () => ({ app: { state: {} } }))
vi.mock('../src/init/world-scene', () => ({}))
vi.mock('../src/ui/inspect-feature', () => ({}))
vi.mock('../src/features/feature-draft', () => ({}))
vi.mock('../src/avatar', () => ({ default: class {} }))
vi.mock('../src/features/create', () => ({ getAxes: () => [BABYLON.Axis.Y] }))
vi.mock('../src/textures/textures', () => ({}))
vi.mock('../src/tools/gizmos', () => ({ hasGizmos: () => false, rebindGizmos: vi.fn() }))
vi.mock('../src/utils/camera', () => ({ cameraPosition: () => BABYLON.Vector3.Zero() }))

let scene: BABYLON.Scene
let parcel: any
let tool: FeatureTool
const pick = { pickedPoint: new BABYLON.Vector3(110, 0, 10), getNormal: () => BABYLON.Axis.Y } as BABYLON.PickingInfo

beforeEach(() => {
  scene = new BABYLON.Scene(new BABYLON.NullEngine())
  const transform = new BABYLON.TransformNode('parcel', scene)
  transform.position.x = 100
  transform.computeWorldMatrix(true)
  parcel = {
    transform,
    featureRoot: transform,
    canEdit: true,
    features: [],
    featuresList: [],
    getFeatureByUuid: (id: string) => parcel.featuresList.find((f: any) => f.uuid === id),
    budget: { consume: vi.fn(), unconsume: vi.fn() },
    sendPatch: vi.fn(),
  }
  const controls = { user: { getParcels: () => [parcel] } }
  tool = new FeatureTool(scene, null, {} as any, controls as any, {} as any, (s, p, id, d: any) => (d.type === 'group' ? new Group(s, p, id, d) : new Cube(s, p, id, d)))
  tool.selection.parcel = parcel
})

afterEach(() => {
  tool.deactivate()
  vi.unstubAllGlobals()
  checkedFeatures.value = {}
  selectedFeature.value = undefined
  nearestEditableParcel.value = undefined
  scene.getEngine().dispose()
})

async function pair(x = 2) {
  const cubes = await Promise.all(
    [x, x + 2].map(async (n) => {
      const cube = new Cube(scene, parcel, String(n), { type: 'cube', position: [n, 1, 3], rotation: [0, 0, 0], scale: [1, 1, 1] } as any)
      await cube.generate()
      parcel.featuresList.push(cube)
      return cube
    }),
  )
  return cubes
}

function editor(feature: Cube | Group) {
  const ui = Object.assign(Object.create(UserInterface.prototype), {
    activeTool: tool,
    featureTool: tool,
    connector: { controls: { firstPersonView: true } },
    grid: { nearestEditableParcel: () => parcel },
    state: { pane: 'edit', editor: feature.constructor, feature },
    setState(patch: any) {
      Object.assign(this.state, patch)
    },
  })
  vi.stubGlobal('ui', ui)
  tool.setMode('edit')
  tool.activate()
  return ui
}

test('a failed look leaves no group, partial patches or consumed slots', async () => {
  const child = { type: 'cube', scale: [1, 1, 1], position: [0, 1, 0], rotation: [0, 0, 0] } as const
  const template = { ...Group.template, children: [child, child] } as any
  tool.setModeAdd(template)
  tool.selection.parcel = parcel
  tool.selection.look = new BABYLON.BoundingBox(BABYLON.Vector3.Zero(), BABYLON.Vector3.One())
  parcel.id = 42
  const grid = Object.create(Grid.prototype)
  Object.defineProperty(grid, 'isOpen', { value: true })
  grid.sendMessage = vi.fn()
  tool.grid = grid
  parcel.budget.hasBudgetForFeature = () => ({ pass: true })
  const generate = vi.spyOn(Cube.prototype, 'generate').mockRejectedValueOnce(new Error('Model failed'))
  try {
    await expect(tool.addFeature(template)).rejects.toThrow('Could not place the full look')
    expect(generate).toHaveBeenCalledTimes(2)
    expect(parcel.featuresList).toHaveLength(0)
    expect(parcel.sendPatch).not.toHaveBeenCalled()
    expect(parcel.budget.consume).not.toHaveBeenCalled()
    const interrupted = tool.addFeature(template)
    await vi.waitFor(() => expect(grid.sendMessage).toHaveBeenCalledTimes(1))
    expect(parcel.features).toHaveLength(0)
    grid.onClose()
    await expect(interrupted).rejects.toThrow('Connection lost')
    expect(parcel.featuresList).toHaveLength(0)
    expect(parcel.budget.consume).not.toHaveBeenCalled()

    const saving = tool.addFeature(template)
    await vi.waitFor(() => expect(grid.sendMessage).toHaveBeenCalledTimes(2))
    const { patch } = grid.sendMessage.mock.calls[1][0]
    expect(Object.keys(patch.features)).toHaveLength(3)
    expect(parcel.features).toHaveLength(0)
    grid.onMessage({ data: JSON.stringify({ type: 'look-saved', parcelId: 42, uuid: patch.look }) })
    const group = (await saving) as Group
    expect(group.children).toHaveLength(2)
    expect(parcel.features).toHaveLength(3)
    expect(parcel.sendPatch).not.toHaveBeenCalled()
  } finally {
    generate.mockRestore()
  }
})

test.each(['moveFeature', 'copyFeature'] as const)('toolbar %s accepts a placement after editing a group', async (action) => {
  await tool.createGroup(await pair())
  const group = tool.selection.feature as Group
  const ui = editor(group)
  parcel.budget.hasBudgetForFeature = () => ({ pass: true })
  tool.controls.pickForPointer = () => pick
  tool.grid.nearestEditableParcel = () => parcel
  ui[action](group)
  scene.onPointerObservable.notifyObservers(new BABYLON.PointerInfo(BABYLON.PointerEventTypes.POINTERMOVE, { button: 0 } as any, pick))
  expect(tool.spawnPoint.x).toBeCloseTo(10)
  expect(ui.state.editor).toBeUndefined()
  expect(ui.state.feature).toBeUndefined()
  expect(scene.pointerMovePredicate?.({ name: 'voxel-field/opaque', isVisible: true, isPickable: true } as any)).toBe(true)
})

test('shift-click in the feature list groups the selected objects', async () => {
  const [a, b] = await pair()
  const root = document.createElement('div')
  nearestEditableParcel.value = parcel
  selectedFeature.value = a
  const ui = editor(a)
  Element.prototype.scrollIntoView = vi.fn()
  act(() => render(h(EditPane, { scene, parcel }), root))
  act(() => {
    root.querySelectorAll('a')[1].dispatchEvent(new MouseEvent('click', { shiftKey: true }))
  })
  expect(root.querySelectorAll('li.selected')).toHaveLength(2)
  await act(async () => {
    root.querySelector('button')!.click()
  })
  expect(ui.state.feature.children).toEqual([a, b])
  render(null, root)
  delete (Element.prototype as any).scrollIntoView
})

test('world picks edit the group and the feature list can still edit one child', async () => {
  const cubes = await pair()
  await tool.createGroup(cubes)
  const group = tool.selection.feature as Group
  const child = cubes[0]
  const ui = editor(child)
  child.onContextClick()
  expect(ui.state.feature).toBe(group)
  child.openEditor()
  expect(ui.state.feature).toBe(child)
  const hit = Object.assign(new BABYLON.PickingInfo(), pick, { pickedMesh: child.mesh })
  expect(tool.updateSelectorAndSpawnPoint(hit)).toBe(true)
  expect(tool.selection.feature).toBe(group)
})

test('groups cannot span parcels', async () => {
  const [a, b] = await pair()
  b.parcel = { ...parcel }
  expect(canGroup([a, b])).toBe(false)
})

test('creating a second group leaves the first one alone', async () => {
  await tool.createGroup(await pair())
  const first = tool.selection.feature!
  const state = structuredClone(first.description)
  await tool.createGroup(await pair(6))
  expect(first.description).toEqual(state)
})

test('grouping and dissolving keep rotated objects in place', async () => {
  const cubes = await pair()
  cubes[0].set({ rotation: [0, 1, 0], scale: [1, 2, 3] })
  const before = cubes[0].absolutePosition.clone()
  await tool.createGroup(cubes)
  const group = tool.selection.feature as Group
  expect(BABYLON.Vector3.Distance(cubes[0].absolutePosition, before)).toBeLessThan(0.0001)
  group.set({ rotation: [0, Math.PI / 2, 0] })
  const moved = cubes[0].absolutePosition.clone()
  group.dissolve()
  expect(BABYLON.Vector3.Distance(cubes[0].absolutePosition, moved)).toBeLessThan(0.0001)
  expect(cubes[0].groupId).toBeNull()
  expect(parcel.sendPatch.mock.calls.filter(([patch]: any) => patch.features[group.uuid] === null)).toHaveLength(1)
})

test('moving and rotating a nested group moves its solid cube in Rapier', async () => {
  await initPhysics()
  const cubes = await pair()
  const solid = cubes[0]
  solid.set({ collidable: true })
  await tool.createGroup(cubes)
  const inner = tool.selection.feature as Group
  await tool.createGroup([inner, ...(await pair(6))])
  const outer = tool.selection.feature as Group
  const blocked = (point: BABYLON.Vector3) => {
    stepPhysics(1 / 60)
    return !!physics()!.projectPoint(point, true)?.isInside
  }
  const start = solid.absolutePosition.clone()
  expect(blocked(start)).toBe(true)
  expect(blocked(cubes[1].absolutePosition)).toBe(false)
  outer.set({ position: [outer.position.x + 5, outer.position.y, outer.position.z] })
  const moved = solid.absolutePosition.clone()
  expect(blocked(start)).toBe(false)
  expect(blocked(moved)).toBe(true)
  outer.set({ rotation: [0, Math.PI / 2, 0] })
  expect(blocked(moved)).toBe(false)
  expect(blocked(solid.absolutePosition)).toBe(true)
  solid.dispose()
})

test('move places the group on the picked point', async () => {
  await tool.createGroup(await pair())
  const group = tool.selection.feature!
  tool.setModeMove(group)
  tool.updateSelectorAndSpawnPoint(pick)
  await tool.moveFeature()
  expect(group.boundingBox!.centerWorld.x).toBeCloseTo(110)
  expect(group.boundingBox!.minimumWorld.y).toBeCloseTo(0)
  expect(group.boundingBox!.centerWorld.z).toBeCloseTo(10)
})

test('copy keeps child offsets and rotation', async () => {
  const cubes = await pair()
  cubes[0].set({ rotation: [0, 1, 0] })
  await tool.createGroup(cubes)
  const group = tool.selection.feature as Group
  tool.setModeAdd(group)
  tool.updateSelectorAndSpawnPoint(pick)
  const copy = (await tool.addFeature(tool.selection.featureTemplate!)) as Group
  expect(copy.children.map((c) => c.tidyPosition)).toEqual(group.children.map((c) => c.tidyPosition))
  expect(copy.children.map((c) => c.tidyRotation)).toEqual(group.children.map((c) => c.tidyRotation))
  expect(copy.boundingBox!.centerWorld.x).toBeCloseTo(110)
})
