import { readFileSync } from 'node:fs'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { costumeParts } from '../common/messages/costumes'
import { AvatarAttachmentManager } from '../src/attachment-manager'
import { CostumePane } from '../src/ui/interact/costume-pane'
import Costumer from '../web/src/costumer'
import { Wearable } from '../web/src/costumer/wearable'
import { runCompute } from '../src/mono-pool'
import { loadVox } from '../src/monoworker/vox'
import { app } from '../web/src/state'

vi.mock('../web/src/state', () => ({ app: { signedIn: true, state: { wallet: 'test' }, setState: vi.fn(), showSnackbar: vi.fn() } }))
vi.mock('../web/src/costumer/wearable-selector', () => ({ default: () => null }))
vi.mock('../web/src/components/panel', () => ({ PanelType: { Success: 'success', Warning: 'warning' } }))
vi.mock('../web/src/costumer/editor', () => ({ Editor: () => null }))
vi.mock('../src/mono-pool', () => ({ runCompute: vi.fn() }))
vi.mock('../src/tools/costume', () => ({ default: vi.fn() }))

const hat = { wid: 'hat', bone: 'Head', position: [0, 0, 0], rotation: [0, 0, 0], scaling: [1, 1, 1] }
const suit = { id: 1, name: 'test', skin: '', wallet: 'test', default_color: undefined, attachments: [hat] }

function editor() {
  const page = new Costumer({ costumeId: '1' })
  page.state.costumes = [suit, { ...suit, id: 2 }]
  page.setState = (state: any) => Object.assign(page.state, state)
  return page
}

function response(body: any) {
  return { ok: true, json: async () => body }
}

function deferred() {
  let resolve!: (value: any) => void
  const promise = new Promise((done) => (resolve = done))
  return { promise, resolve }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.useRealTimers()
})

it('restores the worn costume on mouse leave, focus loss and window blur', async () => {
  const other = { ...suit, id: 2 }
  const manager = { costume: suit, generateCostume: vi.fn() }
  vi.stubGlobal('connector', { persona: { avatar: { attachmentManager: manager } } })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ success: true, costumes: [suit, other], avatar: { costume_id: suit.id } })))
  const root = document.body.appendChild(document.createElement('div'))
  try {
    act(() => render(h(CostumePane, { onEdit: vi.fn() }), root))
    await vi.waitFor(() => expect(root.querySelectorAll('li')).toHaveLength(2))
    const row = root.querySelectorAll('li')[1]
    row.dispatchEvent(new MouseEvent('mouseenter'))
    expect(manager.generateCostume).toHaveBeenLastCalledWith(other, true)
    row.dispatchEvent(new MouseEvent('mouseleave'))
    expect(manager.generateCostume).toHaveBeenLastCalledWith(suit, true)
    row.focus()
    expect(manager.generateCostume).toHaveBeenLastCalledWith(other, true)
    row.blur()
    expect(manager.generateCostume).toHaveBeenLastCalledWith(suit, true)
    row.dispatchEvent(new MouseEvent('mouseenter'))
    expect(manager.generateCostume).toHaveBeenLastCalledWith(other, true)
    window.dispatchEvent(new Event('blur'))
    expect(manager.generateCostume).toHaveBeenLastCalledWith(suit, true)
  } finally {
    render(null, root)
    root.remove()
  }
})

it('keeps mixed-case bones and repairs incomplete transforms without changing the original', () => {
  const [head, spine, missing] = costumeParts([hat, { ...hat, bone: 'Spine1' }, { wid: 'old' } as any])
  expect([head.bone, spine.bone, missing.bone]).toEqual(['head', 'spine1', 'hips'])
  expect(missing.scaling).toEqual([0.5, 0.5, 0.5])
  head.position[0] = 4
  expect(hat.position[0]).toBe(0)
})

it('waits for the last edit before wearing it', async () => {
  const page = editor()
  const put = deferred()
  const request = vi
    .fn()
    .mockReturnValueOnce(put.promise)
    .mockResolvedValue(response({ success: true }))
  vi.stubGlobal('fetch', request)
  await page.updateAttachment(0, { ...hat, wid: 'mask' })
  const wear = page.setActive()
  await Promise.resolve()
  expect(request).toHaveBeenCalledTimes(1)
  expect(JSON.parse(request.mock.calls[0][1].body).attachments[0].wid).toBe('mask')
  put.resolve(response({ success: true }))
  await wear
  expect(request.mock.calls[1][0]).toBe('/api/avatar/appearance')
  expect(app.setState).toHaveBeenCalledWith({ costume: expect.objectContaining({ attachments: [{ ...hat, wid: 'mask' }] }) })
})

it('does not wear or report success when saving fails', async () => {
  const page = editor()
  const request = vi.fn().mockResolvedValue(response({ success: false }))
  vi.stubGlobal('fetch', request)
  await page.updateAttachment(0, hat)
  await page.setActive()
  expect(request).toHaveBeenCalledTimes(1)
  expect(app.showSnackbar).toHaveBeenCalledWith(expect.stringContaining('Could not save'), expect.anything())
  expect(app.setState).not.toHaveBeenCalled()
})

it('does not restore a removed item when the debounce expires', async () => {
  vi.useFakeTimers()
  const page = editor()
  const request = vi.fn().mockResolvedValue(response({ success: true }))
  vi.stubGlobal('fetch', request)
  await page.updateAttachment(0, { ...hat, wid: 'mask' })
  await page.removeAttachment(0)
  await vi.advanceTimersByTimeAsync(1100)
  expect(request).toHaveBeenCalledTimes(1)
  expect(JSON.parse(request.mock.calls[0][1].body).attachments).toEqual([])
})

it('saves both outfits when switching before autosave', async () => {
  const page = editor()
  const request = vi.fn().mockResolvedValue(response({ success: true }))
  vi.stubGlobal('fetch', request)
  await page.updateAttachment(0, { ...hat, wid: 'mask' })
  const previous = page.props
  page.props = { costumeId: '2' }
  page.componentDidUpdate(previous)
  await page.updateAttachment(0, { ...hat, wid: 'crown' })
  await page.setActive()
  const saves = request.mock.calls.filter(([, opts]) => opts.method === 'PUT')
  expect(saves.map(([url, opts]) => [url, JSON.parse(opts.body).attachments[0].wid])).toEqual([
    ['/api/costumes/1', 'mask'],
    ['/api/costumes/2', 'crown'],
  ])
})

it('ignores an older costume response after switching outfits', async () => {
  const first = deferred()
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(response({ success: true, costume: { id: 2 } })),
  )
  const manager = new AvatarAttachmentManager(null!, { setSkin: vi.fn() } as any, 10)
  const pending = manager.loadCostume(undefined, 1)
  await manager.loadCostume(undefined, 2)
  first.resolve(response({ success: true, costume: suit }))
  await pending
  expect(manager.costume_id).toBe(2)
})

it('uses the same geometry and bone transform in Costumer and the game', async () => {
  const engine = new BABYLON.NullEngine()
  try {
    const scene = new BABYLON.Scene(engine)
    const avatarMesh = new BABYLON.Mesh('avatar', scene)
    const skeleton = (avatarMesh.skeleton = new BABYLON.Skeleton('rig', 'rig', scene))
    new BABYLON.Bone('head', skeleton, null, BABYLON.Matrix.Translation(0, 1, 0))
    skeleton.computeAbsoluteMatrices()
    vi.stubGlobal('scene', scene)
    const bytes = new Uint8Array(readFileSync('test/fixtures/2_voxels_diff_mats.vox'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes.buffer })),
    )
    vi.mocked(runCompute).mockImplementation(async (fn) => fn({ loadVox } as any))
    const attachment = { ...hat, position: [0.1, 0.2, -0.05], rotation: [13, 56, 90], scaling: [0.4, 0.6, 0.8] }
    let preview!: BABYLON.Mesh
    const wearable = new Wearable({ scene, selected: false, attachment, onLoad: (_, mesh) => (preview = mesh) })
    await wearable.componentDidMount()
    const manager = new AvatarAttachmentManager(scene, { avatarMesh, skeleton, setSkin: vi.fn() } as any, 10)
    manager.attachments = [attachment]
    await manager.loadAttachments()
    const [game] = manager.attached
    expect(game.getVerticesData('position')).toEqual(preview.getVerticesData('position'))
    expect(game.getVerticesData('color')).toEqual(preview.getVerticesData('color'))
    expect(game.getIndices()).toEqual(preview.getIndices())
    const world = game.computeWorldMatrix(true).asArray()
    preview
      .computeWorldMatrix(true)
      .asArray()
      .forEach((n, i) => expect(n).toBeCloseTo(world[i], 6))

    const meshCount = scene.meshes.length
    const pending = deferred()
    vi.mocked(runCompute).mockImplementationOnce(async () => pending.promise)
    manager.wear({ ...hat, wid: 'trial' })
    manager.remove('trial')
    pending.resolve(await loadVox({ buffer: bytes.buffer, flipX: false, megavox: false, timeoutMs: 1000 }))
    await vi.waitFor(() => expect(scene.meshes.length).toBe(meshCount))
    expect(manager.attached).toEqual([game])
    wearable.componentWillUnmount()
  } finally {
    engine.dispose()
  }
})
