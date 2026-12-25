import { afterEach, expect, it, vi } from 'vitest'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { readNftUrl } from '../common/helpers/nft-url'
import { opensea } from '../src/utils/proxy'
import { NftView } from '../src/ui/html-ui/nft-view'
import showWompView from '../src/ui/html-ui/womp-view'

vi.mock('../common/helpers/ui-helpers', () => ({ openDialog: () => ({ el: dialog, close: vi.fn() }) }))
vi.mock('../src/ui/html-ui/html-ui', () => ({ HTMLUi: {} }))
vi.mock('../web/src/helpers/umami', () => ({ track: vi.fn() }))

const dialog = document.createElement('div')
const nft = readNftUrl('https://objkt.com/tokens/hicetnunc/56436')!
const gateway = 'https://gateway.pinata.cloud/ipfs/'

afterEach(() => {
  render(null, dialog)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function show(mime: string, ok = true) {
  const data = { success: true, identifier: nft.token, contract: nft.contract, image_url: 'https://ipfs.io/ipfs/preview', animation_url: 'ipfs://original/file?part=1' }
  const request = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => data })
    .mockResolvedValueOnce({ ok, headers: new Headers({ 'content-type': mime }) })
  vi.stubGlobal('fetch', request)
  const asset = await opensea(nft.contract, nft.token, nft.chain)
  act(() => render(h(NftView, { asset, feature: {}, dialogEl: dialog, onClose: vi.fn() }), dialog))
  expect(request).toHaveBeenLastCalledWith(gateway + 'original/file?part=1', { method: 'HEAD' })
}

const status = () => dialog.querySelector('[role="status"]')?.textContent
function mediaEvent(selector: string, name: string) {
  act(() => {
    dialog.querySelector(selector)!.dispatchEvent(new Event(name))
  })
}

it('shows the original Objkt GIF instead of the shared thumbnail', async () => {
  await show('image/gif')
  await vi.waitFor(() => expect(dialog.querySelector('img')?.src).toBe(gateway + 'original/file?part=1'))
  expect(status()).toBe('Loading artwork...')
  mediaEvent('img', 'load')
  expect(status()).toBeUndefined()
})

it('keeps the preview if the original is unavailable', async () => {
  await show('text/plain', false)
  expect(dialog.querySelector('img')?.src).toBe(gateway + 'preview')
  mediaEvent('img', 'error')
  expect(status()).toBe("Couldn't load artwork.")
  expect(dialog.querySelector('img')?.style.visibility).toBe('hidden')
})

it('shows a working preview if the original GIF fails', async () => {
  await show('image/gif')
  await vi.waitFor(() => expect(dialog.querySelector('img')?.src).toBe(gateway + 'original/file?part=1'))
  mediaEvent('img', 'error')
  expect(dialog.querySelector('img')?.src).toBe(gateway + 'preview')
  expect(dialog.querySelector('img')?.style.visibility).not.toBe('hidden')
  mediaEvent('img', 'load')
  expect(status()).toBeUndefined()
})

it('waits for cover art even when the audio is ready', async () => {
  await show('audio/mpeg')
  await vi.waitFor(() => expect(dialog.querySelector('audio')).toBeTruthy())
  mediaEvent('audio', 'loadeddata')
  expect(status()).toBe('Loading artwork...')
  mediaEvent('img', 'load')
  expect(status()).toBeUndefined()
})

it('falls back to the preview if a video fails to decode', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably')
  await show('video/mp4')
  await vi.waitFor(() => expect(dialog.querySelector('video')?.poster).toBe(gateway + 'preview'))
  mediaEvent('video', 'loadedmetadata')
  expect(status()).toBe('Loading artwork...')
  mediaEvent('video', 'loadeddata')
  expect(status()).toBeUndefined()
  mediaEvent('video', 'error')
  expect(dialog.querySelector('img')?.src).toBe(gateway + 'preview')
  expect(status()).toBe('Loading artwork...')
  mediaEvent('img', 'load')
  expect(status()).toBeUndefined()
})

it('resets the message for each gallery image', () => {
  const gallery = [{ id: 1 }, { id: 2 }]
  act(() => showWompView(gallery[0], gallery))
  mediaEvent('img', 'load')
  expect(status()).toBeUndefined()
  mediaEvent('.next', 'click')
  expect(dialog.querySelector('img')?.src).toContain('/womps/2.jpg')
  expect(status()).toBe('Loading artwork...')
  mediaEvent('img', 'load')
  expect(status()).toBeUndefined()
})
