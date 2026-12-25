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
