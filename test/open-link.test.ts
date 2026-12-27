import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { route } from 'preact-router'
import openLink from '../src/ui/open-link'
import { opensea } from '../src/utils/proxy'
import showNftView from '../src/ui/html-ui/nft-view'
import { exitPointerLock, openDialog } from '../common/helpers/ui-helpers'

vi.mock('preact-router', () => ({ route: vi.fn(() => true) }))
vi.mock('../src/utils/proxy', () => ({ opensea: vi.fn() }))
vi.mock('../src/ui/html-ui/nft-view', () => ({ default: vi.fn() }))
vi.mock('../common/helpers/ui-helpers', () => ({ exitPointerLock: vi.fn(), openDialog: vi.fn(() => ({ el: document.createElement('div'), close: vi.fn() })) }))

const url = 'https://objkt.com/asset/KT1RJ6PbjHpwc3M5rw5s2Nbmefwbuwbdxton/555'
beforeEach(() => {
  vi.clearAllMocks()
  history.replaceState(null, '', '/play')
})
afterEach(() => vi.unstubAllGlobals())

it('opens objkt token links in the NFT detail display', async () => {
  const asset = { name: 'art' }
  vi.mocked(opensea).mockResolvedValue(asset)
  await openLink(url)
  expect(opensea).toHaveBeenCalledWith('KT1RJ6PbjHpwc3M5rw5s2Nbmefwbuwbdxton', '555', 1729)
  expect(showNftView).toHaveBeenCalledWith({ asset })
  expect(openDialog).not.toHaveBeenCalled()
})

it('falls back to the link dialog when metadata fails', async () => {
  vi.mocked(opensea).mockRejectedValue(new Error('offline'))
  await openLink(url)
  expect(showNftView).not.toHaveBeenCalled()
  expect(openDialog).toHaveBeenCalled()
})

it('shows marketplace art inside VR before offering the browser', async () => {
  const browser = vi.fn()
  vi.stubGlobal('connector', { controls: { xr: { active: true, browser } } })
  const asset = { name: 'art' }
  vi.mocked(opensea).mockResolvedValue(asset)
  await openLink('https://opensea.io/assets/ethereum/0xabb3738f04dc2ec20f4ae4462c3d069d02ae045b/812')
  expect(showNftView).toHaveBeenCalledWith({ asset })
  expect(browser).not.toHaveBeenCalled()
  expect(openDialog).not.toHaveBeenCalled()
})

it('keeps travel in VR and shows the full link before leaving', async () => {
  const browser = vi.fn(() => true)
  const teleport = vi.fn()
  vi.stubGlobal('connector', { controls: { xr: { active: true, browser } } })
  vi.stubGlobal('persona', { teleport })
  await openLink('https://voxels.com/play?coords=N@2W,5S')
  expect(teleport).toHaveBeenCalledWith('/play?coords=N@2W,5S')
  const href = 'https://gallery.example.org/visit?show=one#room'
  await openLink(href)
  expect(browser).toHaveBeenCalledExactlyOnceWith('gallery.example.org', href, expect.any(Function))
  expect(route).not.toHaveBeenCalled()
  expect(openDialog).not.toHaveBeenCalled()
})

it('does not fetch NFT metadata for ordinary links', async () => {
  await openLink('https://example.com')
  expect(opensea).not.toHaveBeenCalled()
  const { el } = vi.mocked(openDialog).mock.results[0].value
  expect(el.querySelector('strong').textContent).toBe('example.com')
  expect(el.querySelector('details')).toBeNull()
})

const jersey = '/collections/polygon/0xf63897449e334f895dF66477087Cc9a59750c491/14'
it.each(['www.voxels.com', 'voxels.com', 'www.cryptovoxels.com', 'cryptovoxels.com', 'retro.voxels.com'])('opens %s collectibles in place without a prompt', async (host) => {
  history.replaceState(null, '', '/play?coords=W@688W,138N')
  await openLink(`https://${host}${jersey}`)
  expect(exitPointerLock).toHaveBeenCalled()
  expect(route).toHaveBeenCalledWith(jersey + '?coords=W%40688W%2C138N')
  expect(openDialog).not.toHaveBeenCalled()
})

it('uses the live position instead of copied or stale coordinates', async () => {
  vi.stubGlobal('connector', { controls: { getCoords: () => 'W@688W,138N' } })
  history.replaceState(null, '', '/play?coords=N@690W,142N')
  await openLink('https://www.voxels.com' + jersey + '?coords=N@2W,5S&view=details#item')
  expect(route).toHaveBeenCalledWith(jersey + '?coords=W%40688W%2C138N&view=details#item')
})

it('drops copied coordinates even before the first position update', async () => {
  await openLink('https://voxels.com' + jersey + '?coords=N@2W,5S')
  expect(route).toHaveBeenCalledWith(jersey)
})

it('keeps the destination of an explicit travel link', async () => {
  await openLink('https://voxels.com/play?coords=N@2W,5S')
  expect(route).toHaveBeenCalledWith('/play?coords=N@2W,5S')
  expect(openDialog).not.toHaveBeenCalled()
})

it.each(['notvoxels.com', 'voxels.com.example.org', 'voxels.com@example.org', 'ugc.voxels.com', 'voxels.com:8443', 'voxels.com//example.org'])('keeps %s external', async (host) => {
  await openLink(`https://${host}/`)
  expect(route).not.toHaveBeenCalled()
  expect(vi.mocked(openDialog).mock.results[0].value.el.querySelector('a').target).toBe('_blank')
})

it.each(['not a url', 'javascript:void(0)', 'data:text/plain,test', 'ftp://voxels.com/'])('ignores invalid or unsupported links like %s', async (url) => {
  await openLink(url)
  expect(route).not.toHaveBeenCalled()
  expect(openDialog).not.toHaveBeenCalled()
})

it('shows the host and path with one explicit link to the full destination', async () => {
  const href = 'https://gallery.example.com:8443/shop?collection=summer#prints'
  await openLink(href)
  const { el } = vi.mocked(openDialog).mock.results[0].value
  expect(el.querySelector('strong').textContent).toBe('gallery.example.com:8443')
  expect(el.querySelector('code').textContent).toBe('/shop')
  expect(el.querySelector('details code').textContent).toBe(href)
  expect(el.querySelectorAll('a')).toHaveLength(1)
  expect(el.querySelector('a').href).toBe(href)
  expect(el.querySelector('a').target).toBe('_blank')
})
