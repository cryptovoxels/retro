import { expect, it, vi } from 'vitest'
import { act } from 'preact/test-utils'
import { requestThumb } from '../web/src/helpers/voxel-thumb'
import { isLookPath, playUrl } from '../common/helpers/ui-helpers'
import showCollectible, { tryShortcut } from '../src/ui/html-ui/collectible-ui'

vi.mock('../web/src/state', () => ({ app: {} }))
vi.mock('../web/src/helpers/voxel-thumb', () => ({ requestThumb: vi.fn(async (src: string) => 'blob:' + src) }))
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

it('falls back to the wearable PNG before asking for a retry', async () => {
  const feature = { description: { collectible: { name: 'Puffer', token_id: 24 } }, collectibleWid: 'coat' }
  const image = () => document.querySelector<HTMLImageElement>('img[alt="Puffer"]')
  const png = 'https://www.voxels.com/renderer/v1/wearable/coat.png'
  HTMLDialogElement.prototype.show = vi.fn()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  try {
    vi.mocked(requestThumb).mockRejectedValueOnce(Error('worker unavailable'))
    await act(async () => showCollectible(feature as any))
    await vi.waitFor(() => expect(image()?.src).toBe(png))
    act(() => void image()!.dispatchEvent(new Event('error')))
    const retry = document.querySelector<HTMLButtonElement>('.wearable-view section button')
    expect(retry?.textContent).toBe('Retry artwork')
    act(() => retry!.click())
    await vi.waitFor(() => expect(image()?.src).toBe('blob:/api/collectibles/coat/vox'))
    act(() => void image()!.dispatchEvent(new Event('error')))
    expect(image()?.src).toBe(png)
  } finally {
    document.querySelector<HTMLButtonElement>('.wearable-view .close')?.click()
    await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
    delete (HTMLDialogElement.prototype as any).show
    vi.unstubAllGlobals()
  }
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
  canvas.id = 'renderCanvas'
  canvas.tabIndex = 0
  document.body.appendChild(canvas)
  const rotation = { x: 0.4, y: 0.3, clone: () => ({ x: rotation.x, y: rotation.y }), set: (x: number, y: number) => Object.assign(rotation, { x, y }), copyFrom: (v: object) => Object.assign(rotation, v) }
  const controls = {
    persona: { rotation: { y: 0.3 } },
    targetCameraDistance: 1.5,
    cameraDistance: 1.5,
    camera: { fov: 1.2, rotation, orbitHeight: 0, getScene: () => ({ getEngine: () => ({ getRenderingCanvas: () => canvas }) }), cameraRotation: { set: vi.fn() }, inputs: { attached: {} } },
    autoPerspective: true,
    enterThirdPerson: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
    enterFirstPerson: vi.fn(),
    disableMovement: vi.fn(),
    move: { setAll: vi.fn() },
  }
  const exit = vi.fn(() => Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: null }))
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
    expect(controls.enterThirdPerson).toHaveBeenCalledTimes(1)
    expect(controls.autoPerspective).toBe(false)
    expect(controls.disableMovement).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(canvas)
    expect(document.querySelector('.try-look')?.classList.contains('pointer-lock-close')).toBe(false)
    expect(rotation.y).toBeCloseTo(0.3)
    expect(controls.camera.orbitHeight).toBe(0)
    expect(controls.targetCameraDistance).toBe(1.5)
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
    expect(controls.autoPerspective).toBe(true)
    expect(controls.enterFirstPerson).toHaveBeenCalledTimes(1)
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
    expect(controls.enterFirstPerson).toHaveBeenCalledTimes(1)
  } finally {
    canvas.remove()
    delete (document as any).pointerLockElement
    delete (document as any).exitPointerLock
    delete (HTMLDialogElement.prototype as any).show
    delete (HTMLDialogElement.prototype as any).close
    vi.unstubAllGlobals()
  }
})

it('returns from a look to the current world coordinates, including before the player loads', () => {
  const previous = location.href
  try {
    history.replaceState(null, '', '/shop/looks/gone?coords=SE@689W,105N')
    expect(isLookPath()).toBe(true)
    expect(playUrl()).toBe('/play?coords=SE%40689W%2C105N')
    vi.stubGlobal('connector', { persona: {}, controls: { getCoords: () => 'S@682W,131N,4U' } })
    expect(playUrl()).toBe('/play?coords=S%40682W%2C131N%2C4U')
    expect(isLookPath('/shop/looks')).toBe(true)
    expect(isLookPath('/shop/sell/1')).toBe(false)
  } finally {
    vi.unstubAllGlobals()
    history.replaceState(null, '', previous)
  }
})

it('shows one nearby shortcut and removes it when the wearer leaves', () => {
  const after = new BABYLON.Observable<BABYLON.Scene>()
  const scene = { onAfterRenderObservable: after, getFrameId: () => 6, activeCamera: { isInFrustum: () => true } }
  const parcel = {}
  vi.stubGlobal('connector', { persona: { avatar: { absolutePosition: BABYLON.Vector3.Zero() } }, enteredParcel: parcel })
  vi.stubGlobal('scene', scene)
  const item = (name: string, x: number) => ({ parcel, mesh: { absolutePosition: new BABYLON.Vector3(x, 0, 0) }, collectible: { name } })
  const cap = item('Cap', 1)
  const leave = [tryShortcut(cap as any), tryShortcut(item('Jacket', 2) as any)]
  const tick = () => after.notifyObservers(scene as any)
  const buttons = () => [...document.querySelectorAll('button')].map((b) => b.textContent)
  try {
    tick()
    expect(buttons()).toEqual(['Try on Cap'])
    cap.mesh.absolutePosition.x = 3
    tick()
    expect(buttons()).toEqual(['Try on Jacket'])
    leave.pop()!()
    tick()
    expect(buttons()).toEqual(['Try on Cap'])
  } finally {
    leave.forEach((remove) => remove())
    vi.unstubAllGlobals()
  }
  expect(buttons()).toEqual([])
})
