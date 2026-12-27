import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { uploadWithProgress } from '../common/helpers/upload-media'
import { Animations } from '../src/avatar-animations'
import { AvatarTab } from '../src/ui/avatar-tab'
import { compileVrm } from '../src/vrm'
import { clearCostumes } from '../web/src/costumer/utils'

vi.mock('../common/helpers/upload-media', () => ({ uploadWithProgress: vi.fn() }))
vi.mock('../src/vrm', () => ({ compileVrm: vi.fn() }))
vi.mock('../web/src/costumer/utils', () => ({ clearCostumes: vi.fn() }))
vi.mock('../web/src/state', () => ({ app: { state: { costume: { id: 1, name: 'lion' } } } }))
vi.mock('../src/controls/orbit', () => ({
  default: class {
    dispose = vi.fn()
  },
}))

const root = document.createElement('div')
afterEach(() => {
  render(null, root)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function setup() {
  const avatar = {
    src: 'ugc://old.vrm',
    animationOverride: null,
    wearPreview: vi.fn(async (src: string) => {
      avatar.src = src
      return true
    }),
    clearPreview: vi.fn((src = 'ugc://old.vrm') => {
      avatar.src = src
    }),
  }
  const controls = { camera: { rotation: { set: vi.fn() } }, persona: { rotation: { y: 0 } } }
  vi.stubGlobal('connector', { persona: { avatar }, controls })
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:fit'), revokeObjectURL: vi.fn() })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
  vi.mocked(compileVrm).mockResolvedValue({ bytes: new Uint8Array([1]), errors: [], changes: 'scaled to 84% to fit' })
  vi.mocked(uploadWithProgress).mockResolvedValue({ success: true, location: 'ugc://new.vrm' })
  let tab!: AvatarTab
  act(() =>
    render(
      h(AvatarTab, {
        ref: (instance: AvatarTab | null) => {
          if (instance) tab = instance
        },
      } as any),
      root,
    ),
  )
  const choose = () => act(async () => tab.onFile({ target: { files: [new File([], 'fit.vrm')] } } as any))
  return { avatar, tab, choose }
}

it('keeps previews local and restores the saved avatar and animation on close', async () => {
  const { avatar, tab, choose } = setup()
  await choose()
  expect(root.textContent).toContain('scaled to 84% to fit')
  act(() => tab.walk())
  expect(avatar.animationOverride).toBe(Animations.Walk)
  act(() => render(null, root))
  expect(avatar.animationOverride).toBeNull()
  expect(avatar.src).toBe('ugc://old.vrm')
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fit')
  expect(uploadWithProgress).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('saves the preview only on request and restores the native costume without changing its id', async () => {
  const { avatar, tab, choose } = setup()
  await choose()
  await act(() => tab.save())
  expect(avatar.src).toBe('ugc://new.vrm')
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fit')
  expect(root.textContent).toContain('wear lion')
  await act(() => tab.save())
  expect(fetch).toHaveBeenLastCalledWith('/api/avatar/appearance', expect.objectContaining({ body: '{"src":null}' }))
  expect(clearCostumes).toHaveBeenCalledTimes(2)
  expect(avatar.src).toBeNull()
  expect(uploadWithProgress).toHaveBeenCalledTimes(1)
})

it('releases a failed preview and never offers to save it', async () => {
  const { avatar, choose } = setup()
  avatar.wearPreview.mockImplementationOnce(async (src) => {
    avatar.src = src
    return false
  })
  await choose()
  expect(avatar.src).toBe('ugc://old.vrm')
  expect(root.textContent).toContain('could not preview')
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fit')
  expect(uploadWithProgress).not.toHaveBeenCalled()
})
