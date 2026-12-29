import { expect, it, vi } from 'vitest'
import { act } from 'preact/test-utils'
import showCollectible from '../src/ui/html-ui/collectible-ui'

vi.mock('../web/src/state', () => ({ app: {} }))
vi.mock('../web/src/helpers/voxel-thumb', () => ({ requestThumb: async (src: string) => 'blob:' + src }))
const fetchLook = async (url: string) => ({
  ok: true,
  json: async () =>
    new URL(url, location.origin).searchParams.get('wid') === 'hood'
      ? { looks: [{ hash: 'fit', name: 'GONE' }] }
      : {
          listing: {
            costume: {
              name: 'GONE',
              attachments: [
                { wid: 'hood', bone: 'head' },
                { wid: 'jacket', bone: 'spine2' },
              ],
            },
          },
        },
})

it('keeps wearable actions clickable and restores the previous fit after trying a full look', async () => {
  const original = { name: 'Mine', attachments: [] }
  const manager = {
    costume: original,
    attachments: [],
    generateCostume(c: any) {
      this.costume = c
    },
  }
  const engine = { setBlur: vi.fn() }
  const controls = { enterThirdPerson: vi.fn(), enterFirstPerson: vi.fn() }
  const exit = vi.fn()
  const button = (label: string) => Array.from(document.querySelectorAll('button')).find((el) => el.textContent === label)
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: document.body })
  document.exitPointerLock = exit
  HTMLDialogElement.prototype.showModal = vi.fn()
  HTMLDialogElement.prototype.close = vi.fn()
  vi.stubGlobal('fetch', fetchLook)
  vi.stubGlobal('engine', engine)
  vi.stubGlobal('connector', { persona: { avatar: { attachmentManager: manager } }, enteredParcel: {}, controls })
  try {
    act(() => showCollectible({ description: { tryable: true, collectible: { id: 'hood', name: 'Hood', chain_id: 137 } }, collectibleWid: 'hood' } as any))
    await vi.waitFor(() => expect(button('Try full look')).toBeTruthy())
    expect(document.querySelector('img[alt="Hood"]')?.getAttribute('src')).toBe('blob:/api/collectibles/hood/vox')
    expect(button('Try it on')?.disabled).toBe(false)
    expect(exit).toHaveBeenCalled()
    expect(document.querySelector('.fastview')).toBeNull()
    expect(button('View set')).toBeTruthy()
    act(() => button('Try full look')!.click())
    await vi.waitFor(() => expect(button('Just this item')).toBeTruthy())
    expect(engine.setBlur).toHaveBeenLastCalledWith(false)
    expect(manager.costume.attachments).toHaveLength(2)
    act(() => button('Just this item')!.click())
    expect(manager.costume.attachments).toHaveLength(1)
    act(() => button('Full look')!.click())
    expect(manager.costume.attachments).toHaveLength(2)
    act(() => button('Done')!.click())
    expect(manager.costume).toBe(original)
  } finally {
    delete (document as any).pointerLockElement
    delete (document as any).exitPointerLock
    delete (HTMLDialogElement.prototype as any).showModal
    delete (HTMLDialogElement.prototype as any).close
    vi.unstubAllGlobals()
  }
})
