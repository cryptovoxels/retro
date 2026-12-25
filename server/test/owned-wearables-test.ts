import { afterEach, expect, it, vi } from 'vitest'
import avatars from '../controllers/avatars'

vi.mock('../avatar', () => ({ default: {} }))
vi.mock('../handlers/update-avatar', () => ({ default: vi.fn(), updateAvatarAppearance: vi.fn(), suspendAvatar: vi.fn(), unsuspendAvatar: vi.fn(), getAvatarSuspended: vi.fn() }))
vi.mock('../lib/ethereum-helpers', () => ({}))

const address = '0x' + 'ab'.repeat(20)
const item = { collection_id: 1, collection_address: address, chain_id: 1, token_id: 10 }
const free = { ...item, token_id: 12, is_free: true }
const authored = { ...item, token_id: 13 }
const polygon = { ...item, collection_id: 2, chain_id: 137 }

async function inventory() {
  const rows: any = {
    'sql/avatar/assets-authored': [authored, item],
    'sql/avatar/assets-free': [free],
    'sql/avatar/collection-addresses': [
      { address, chainid: 1 },
      { address, chainid: 137 },
    ],
    'sql/avatar/assets-by-contracts': [item, free, authored, polygon, { ...item, token_id: 16 }],
  }
  const db = { query: (key: string) => ({ rows: rows[key] }) }
  const app = { get: vi.fn(), post: vi.fn() }
  avatars(db as any, { authenticate: vi.fn() } as any, app as any)
  const handler = app.get.mock.calls.find(([path]) => path === '/api/avatars/:wallet/assets')![2]
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
  await handler({ params: { wallet: address } }, res)
  return res.json.mock.calls[0][0]
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('checks every page, keeps token IDs on the right chain and excludes free or authored items without a balance', async () => {
  vi.stubEnv('ALCHEMY_ETH_API_KEY', 'test')
  vi.stubEnv('ALCHEMY_MATIC_API_KEY', 'test')
  const nft = { contract: { address }, tokenId: '10', balance: '2' }
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ownedNfts: [nft], pageKey: 'next' }))
    .mockResolvedValueOnce(
      Response.json({
        ownedNfts: [
          { ...nft, tokenId: '0x0c' },
          { ...nft, tokenId: '13', balance: '0' },
        ],
      }),
    )
    .mockResolvedValueOnce(Response.json({ ownedNfts: [] }))
  vi.stubGlobal('fetch', request)
  const { assets, ownership_incomplete } = await inventory()
  expect(ownership_incomplete).toBe(false)
  expect(new URL(request.mock.calls[1][0]).searchParams.get('pageKey')).toBe('next')
  expect(new URL(request.mock.calls[2][0]).searchParams.has('pageKey')).toBe(false)
  expect(assets.filter((a: any) => a.is_owned)).toEqual([
    { ...free, quantity: 2, is_owned: true },
    { ...item, quantity: 2, is_owned: true, is_free: false },
  ])
  expect(assets).toContainEqual({ ...authored, is_owned: false, quantity: 1 })
})

it('keeps verified results and reports an incomplete inventory if another chain fails', async () => {
  vi.stubEnv('OPENSEA_APIKEY', undefined)
  vi.stubEnv('ALCHEMY_ETH_API_KEY', 'test')
  vi.stubEnv('ALCHEMY_MATIC_API_KEY', 'test')
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce(Response.json({ ownedNfts: [{ contractAddress: address, tokenId: '10', balance: '1' }] })),
  )
  const { assets, ownership_incomplete } = await inventory()
  expect(ownership_incomplete).toBe(true)
  expect(assets.filter((a: any) => a.is_owned)).toEqual([{ ...polygon, quantity: 1, is_owned: true }])
})

it('checks all Polygon wallet pages through the shared app if the dedicated lookup fails', async () => {
  vi.stubEnv('ALCHEMY_ETH_API_KEY', 'shared')
  vi.stubEnv('ALCHEMY_MATIC_API_KEY', 'matic')
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ownedNfts: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ ownedNfts: [], pageKey: 'more' }))
    .mockResolvedValueOnce(Response.json({ ownedNfts: [{ contractAddress: address, tokenId: '10', balance: '8' }] }))
  vi.stubGlobal('fetch', request)
  const { assets, ownership_incomplete } = await inventory()
  const url = new URL(request.mock.calls[3][0])
  expect(url.host).toBe('polygon-mainnet.g.alchemy.com')
  expect(url.pathname).toBe('/nft/v3/shared/getNFTsForOwner')
  expect(url.searchParams.get('pageKey')).toBe('more')
  expect(ownership_incomplete).toBe(false)
  expect(assets.filter((a: any) => a.is_owned)).toEqual([{ ...polygon, quantity: 8, is_owned: true }])
})

it('reports OpenSea-only results as partial without mixing in unrelated tokens or losing Ethereum', async () => {
  vi.stubEnv('ALCHEMY_ETH_API_KEY', 'eth')
  vi.stubEnv('ALCHEMY_MATIC_API_KEY', 'eth')
  vi.stubEnv('OPENSEA_APIKEY', 'backup')
  const nft = { contract: address, identifier: '10', quantity: 3 }
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ownedNfts: [{ contractAddress: address, tokenId: '10', balance: '1' }] }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(
      Response.json({
        nfts: [
          { ...nft, quantity: 0 },
          { ...nft, contract: '0x' + 'cd'.repeat(20) },
        ],
        next: 'next+page',
      }),
    )
    .mockResolvedValueOnce(Response.json({ nfts: [nft] }))
  vi.stubGlobal('fetch', request)
  const { assets, ownership_incomplete } = await inventory()
  expect(ownership_incomplete).toBe(true)
  expect(request).toHaveBeenCalledTimes(4)
  const [url, options] = request.mock.calls[3]
  expect(new URL(url).pathname).toBe(`/api/v2/chain/polygon/account/${address}/nfts`)
  expect(new URL(url).searchParams.get('include_auto_hidden')).toBe('true')
  expect(new URL(url).searchParams.get('next')).toBe('next+page')
  expect(options.headers['X-API-KEY']).toBe('backup')
  expect(assets.filter((a: any) => a.is_owned)).toEqual([
    { ...item, quantity: 1, is_owned: true, is_free: false },
    { ...polygon, quantity: 3, is_owned: true },
  ])
})

it('keeps partial holdings and warns if the fallback cannot finish a chain with no primary key', async () => {
  vi.stubEnv('ALCHEMY_ETH_API_KEY', 'test')
  vi.stubEnv('ALCHEMY_MATIC_API_KEY', undefined)
  vi.stubEnv('OPENSEA_APIKEY', 'backup')
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ownedNfts: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ nfts: [{ contract: address, identifier: '10', quantity: 2 }], next: 'cursor' }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
  vi.stubGlobal('fetch', request)
  const { assets, ownership_incomplete } = await inventory()
  expect(ownership_incomplete).toBe(true)
  expect(assets.filter((a: any) => a.is_owned)).toEqual([{ ...polygon, quantity: 2, is_owned: true }])
})

it('fills gaps without overwriting a primary balance or counting zero balances', async () => {
  vi.stubEnv('ALCHEMY_ETH_API_KEY', 'test')
  vi.stubEnv('ALCHEMY_MATIC_API_KEY', 'test')
  vi.stubEnv('OPENSEA_APIKEY', 'backup')
  const nft = { contract: address, identifier: '10', quantity: 1 }
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ownedNfts: [{ contractAddress: address, tokenId: '10', balance: '3' }], pageKey: 'second' }))
    .mockRejectedValueOnce(Error('timeout'))
    .mockResolvedValueOnce(Response.json({ nfts: [nft, { ...nft, identifier: '12', quantity: 0 }, { ...nft, identifier: '16' }] }))
    .mockResolvedValueOnce(Response.json({ ownedNfts: [] }))
  vi.stubGlobal('fetch', request)
  const { assets, ownership_incomplete } = await inventory()
  expect(ownership_incomplete).toBe(true)
  expect(assets.filter((a: any) => a.is_owned)).toEqual([
    { ...item, quantity: 3, is_owned: true, is_free: false },
    { ...item, token_id: 16, quantity: 1, is_owned: true },
  ])
})
