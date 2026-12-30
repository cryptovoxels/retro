import { afterEach, expect, it, vi } from 'vitest'
import metadata, { getCollectibleMetadataV2 } from '../handlers/get-collectible-metadata'
import Wearable from '../wearable'
import Collection from '../collection'

vi.mock('../pg', () => ({ default: {} }))

const id = 'eea90655-48e7-4f68-9eb0-ea7f416de616'
const address = '0x' + 'ab'.repeat(20)
const png = `https://www.voxels.com/renderer/v1/wearable/${id}.png`

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function image(handler: typeof metadata, suppressed = false) {
  const item = new Wearable({ id, name: 'Hood + Mask', token_id: 16, collection_id: 1, suppressed })
  vi.spyOn(item, 'getAuthorName').mockResolvedValue('author')
  vi.spyOn(Wearable, 'loadFromChainInfo').mockResolvedValue(item)
  vi.spyOn(Wearable, 'loadFromTokenIdAndCollectionId').mockResolvedValue(item)
  vi.spyOn(Collection, 'loadFromId').mockResolvedValue(new Collection({ chainId: 137, address }))
  const res = { json: vi.fn() }
  await handler({ params: { id: '16', collection_id: '1', address, chain_identifier: 'polygon' } } as any, res as any)
  return res.json.mock.calls[0][0].image
}

it('renders missing GIFs by wearable UUID on both metadata routes', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })))
  expect(await image(metadata)).toBe(png)
  expect(await image(getCollectibleMetadataV2)).toBe(png)
})

it('keeps existing animations and falls back when storage is down', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { headers: { 'content-type': 'image/gif' } }))
      .mockRejectedValueOnce(new Error('offline')),
  )
  expect(await image(metadata)).toBe(`https://wearables.crvox.com/${id}-hood-mask.gif`)
  expect(await image(metadata)).toBe(png)
})

it('does not request or expose a suppressed preview', async () => {
  vi.stubGlobal('fetch', vi.fn())
  expect(await image(metadata, true)).toBe('')
  expect(fetch).not.toHaveBeenCalled()
})
