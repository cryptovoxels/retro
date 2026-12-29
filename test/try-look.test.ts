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
  const original = {
    name: 'Mine',
    attachments: [
      { wid: 'cap', bone: 'head' },
      { wid: 'coat', bone: 'spine2' },
    ],
  }
  const feature = { description: { tryable: true, collectible: { id: 'hood', name: 'Hood', chain_id: 137 } }, collectibleWid: 'hood', tryOnCollectible: vi.fn(), createAttachment: () => ({ wid: 'hat', bone: 'head' }) }
  const open = (item = feature) => act(() => showCollectible(item as any))
  const manager = {
    costume: original,
    attachments: [],
    generateCostume(c: any) {
      this.costume = c
    },
  }
  const engine = { setBlur: vi.fn() }
  const canvas = document.createElement('canvas')
  const rotation = { x: 0.4, y: 0.3, clone: () => ({ x: rotation.x, y: rotation.y }), set: (x: number, y: number) => Object.assign(rotation, { x, y }), copyFrom: (v: object) => Object.assign(rotation, v) }
  const controls = {
    persona: { rotation: { y: 0.3 } },
    targetCameraDistance: 1.5,
    cameraDistance: 1.5,
    camera: { fov: 1.2, rotation, orbitHeight: 0, getScene: () => ({ getEngine: () => ({ getRenderingCanvas: () => canvas }) }), cameraRotation: { set: vi.fn() }, inputs: { attached: {} } },
    disableMovement: vi.fn(),
    move: { setAll: vi.fn() },
  }
  const exit = vi.fn()
  const button = (label: string) => Array.from(document.querySelectorAll('button')).find((el) => el.textContent === label)
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: document.body })
  document.exitPointerLock = exit
  HTMLDialogElement.prototype.show = vi.fn()
  HTMLDialogElement.prototype.close = vi.fn()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', fetchLook)
  vi.stubGlobal('engine', engine)
  vi.stubGlobal('connector', { persona: { avatar: { attachmentManager: manager } }, enteredParcel: {}, controls })
  try {
    open()
    await vi.waitFor(() => expect(button('Try full look')).toBeTruthy())
    expect(document.querySelector('img[alt="Hood"]')?.getAttribute('src')).toBe('blob:/api/collectibles/hood/vox')
    expect(button('Try it on')?.disabled).toBe(false)
    expect(exit).toHaveBeenCalled()
    expect(document.querySelector('.fastview')).toBeNull()
    expect(button('View set')).toBeTruthy()
    act(() => button('Try full look')!.click())
    await vi.waitFor(() => expect(button('Item only')).toBeTruthy())
    expect(button('Full look')?.getAttribute('aria-pressed')).toBe('true')
    expect(rotation.y).toBeCloseTo(0.3 + Math.PI)
    expect(controls.camera.orbitHeight).toBeLessThan(0)
    expect(controls.targetCameraDistance).toBeGreaterThan(2)
    expect(engine.setBlur).toHaveBeenLastCalledWith(false)
    expect(manager.costume.attachments).toHaveLength(2)
    act(() => button('Item only')!.click())
    expect(manager.costume.attachments.map((a) => a.wid)).toEqual(['coat', 'hood'])
    expect(button('Item only')?.getAttribute('aria-pressed')).toBe('true')
    const single = manager.costume
    act(() => button('Item only')!.click())
    expect(manager.costume).toBe(single)
    act(() => button('Full look')!.click())
    expect(manager.costume.attachments.map((a) => a.wid)).toEqual(['hood', 'jacket'])
    act(() => button('Take off')!.click())
    expect(manager.costume).toBe(original)
    expect(rotation.clone()).toEqual({ x: 0.4, y: 0.3 })
    expect(controls.camera.orbitHeight).toBe(0)
    expect(controls.targetCameraDistance).toBe(1.5)

    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
    open()
    await vi.waitFor(() => expect(button('Try full look')).toBeTruthy())
    act(() => button('Try it on')!.click())
    await vi.waitFor(() => expect(button('Item only')?.getAttribute('aria-pressed')).toBe('true'))
    expect(feature.tryOnCollectible).not.toHaveBeenCalled()
    expect(manager.costume.attachments.map((a) => a.wid)).toEqual(['coat', 'hood'])
    act(() => button('Take off')!.click())
    expect(manager.costume).toBe(original)

    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
    open({ ...feature, collectibleWid: 'hat' })
    act(() => button('Try it on')!.click())
    await vi.waitFor(() => expect(button('Take off')).toBeTruthy())
    expect(button('Full look')).toBeUndefined()
    expect(manager.costume.attachments.map((a) => a.wid)).toEqual(['coat', 'hat'])
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(manager.costume).toBe(original)
    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())

    let resolve!: () => void
    const delayed = vi.fn(async (url: string) => {
      if (url.includes('?wid=')) {
        await new Promise<void>((ready) => (resolve = ready))
        return { ok: true, json: async () => ({ looks: [{ hash: 'pair', name: 'Gloves' }] }) }
      }
      const attachments = ['lefthand', 'righthand'].map((bone) => ({ wid: 'glove', bone }))
      return { ok: true, json: async () => ({ listing: { costume: { name: 'Gloves', attachments } } }) }
    })
    vi.stubGlobal('fetch', delayed)
    const gloves = { ...feature, collectibleWid: 'glove' }
    open(gloves)
    act(() => button('Try it on')!.click())
    expect(button('Loading look... Cancel')).toBeTruthy()
    resolve()
    await vi.waitFor(() => expect(button('Full look')).toBeTruthy())
    expect(manager.costume.attachments.map((a) => a.bone)).toEqual(['head', 'spine2', 'lefthand', 'righthand'])
    expect(button('View set')).toBeTruthy()
    expect(delayed).toHaveBeenCalledTimes(2)
    act(() => button('Take off')!.click())
    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())

    open(gloves)
    act(() => button('Try it on')!.click())
    act(() => button('Loading look... Cancel')!.click())
    resolve()
    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
    expect(delayed).toHaveBeenCalledTimes(3)
    expect(manager.costume).toBe(original)

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('offline')))
    open({ ...feature, collectibleWid: 'hat' })
    act(() => button('Try it on')!.click())
    await vi.waitFor(() => expect(button('Take off')).toBeTruthy())
    expect(manager.costume.attachments.map((a) => a.wid)).toEqual(['coat', 'hat'])
    act(() => button('Take off')!.click())
    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
    expect(manager.costume).toBe(original)
  } finally {
    delete (document as any).pointerLockElement
    delete (document as any).exitPointerLock
    delete (HTMLDialogElement.prototype as any).show
    delete (HTMLDialogElement.prototype as any).close
    vi.unstubAllGlobals()
  }
})
