import { beforeEach, expect, it, vi } from 'vitest'
import openLink from '../src/ui/open-link'
import { opensea } from '../src/utils/proxy'
import showNftView from '../src/ui/html-ui/nft-view'
import { openDialog } from '../common/helpers/ui-helpers'

vi.mock('../src/utils/proxy', () => ({ opensea: vi.fn() }))
vi.mock('../src/ui/html-ui/nft-view', () => ({ default: vi.fn() }))
vi.mock('../common/helpers/ui-helpers', () => ({ openDialog: vi.fn(() => ({ el: document.createElement('div'), close: vi.fn() })) }))

const url = 'https://objkt.com/asset/KT1RJ6PbjHpwc3M5rw5s2Nbmefwbuwbdxton/555'
beforeEach(() => vi.clearAllMocks())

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

it('does not fetch NFT metadata for ordinary links', async () => {
  await openLink('https://example.com')
  expect(opensea).not.toHaveBeenCalled()
  const { el } = vi.mocked(openDialog).mock.results[0].value
  expect(el.querySelector('strong').textContent).toBe('example.com')
  expect(el.querySelector('details')).toBeNull()
})

it.each(['www.voxels.com', 'voxels.com', 'www.cryptovoxels.com', 'cryptovoxels.com'])('keeps %s collection links in the current tab', async (host) => {
  const href = `https://${host}/collections/polygon/0xf63897449e334f895dF66477087Cc9a59750c491/14`
  await openLink(href)
  const { el } = vi.mocked(openDialog).mock.results[0].value
  expect(el.textContent).toContain('Open in this tab?')
  expect(el.querySelector('a').href).toBe(href)
  expect(el.querySelector('a').target).toBe('_self')
})

it.each(['notvoxels.com', 'voxels.com.example.org'])('keeps %s external', async (host) => {
  await openLink(`https://${host}/`)
  expect(vi.mocked(openDialog).mock.results[0].value.el.querySelector('a').target).toBe('_blank')
})

it.each(['not a url', 'javascript:void(0)', 'data:text/plain,test', 'ftp://voxels.com/'])('ignores invalid or unsupported links like %s', async (url) => {
  await openLink(url)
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
