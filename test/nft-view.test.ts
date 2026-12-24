import { afterEach, expect, it, vi } from 'vitest'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { readNftUrl } from '../common/helpers/nft-url'
import { opensea } from '../src/utils/proxy'
import { NftView } from '../src/ui/html-ui/nft-view'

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

it('shows the original Objkt GIF instead of the shared thumbnail', async () => {
  await show('image/gif')
  await vi.waitFor(() => expect(dialog.querySelector('img')?.src).toBe(gateway + 'original/file?part=1'))
})

it('keeps the preview if the original is unavailable', async () => {
  await show('text/plain', false)
  expect(dialog.querySelector('img')?.src).toBe(gateway + 'preview')
})

it('falls back to the preview if a video fails to decode', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably')
  await show('video/mp4')
  await vi.waitFor(() => expect(dialog.querySelector('video')?.poster).toBe(gateway + 'preview'))
  act(() => {
    dialog.querySelector('video')!.dispatchEvent(new Event('error'))
  })
  expect(dialog.querySelector('img')?.src).toBe(gateway + 'preview')
})
