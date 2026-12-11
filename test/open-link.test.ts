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
  expect(openDialog).toHaveBeenCalled()
})
