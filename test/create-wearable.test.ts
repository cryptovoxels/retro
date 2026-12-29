import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Collection from '../web/src/collection'
import WearableNew from '../web/src/wearable-new'
import { route } from 'preact-router'
import WearableSelector from '../web/src/costumer/wearable-selector'
import { deployCollection, mintWearable } from '../web/src/helpers/mint-collection'
import { collectionChains } from '../common/helpers/chain-helpers'
import { changeNetwork } from '../web/src/auth/login-helper'
import cachedFetch from '../web/src/helpers/cached-fetch'

const mint = vi.hoisted(() => vi.fn())
const launch = vi.hoisted(() => vi.fn())
const network = vi.hoisted(() => vi.fn())
vi.mock('../web/src/state', () => ({ AppEvent: { Change: 'change' }, app: { on: vi.fn(), off: vi.fn(), signedIn: true, wallet: 'owner', state: { wallet: 'owner' }, isAdmin: () => false } }))
vi.mock('preact-router', () => ({ route: vi.fn() }))
vi.mock('../web/src/auth/login', () => ({ Login: () => null }))
vi.mock('../web/src/costumer/fitting', () => ({
  initialFit: () => ({ position: [0, 0.21, 0], rotation: [0, 0, 0], scaling: [0.5, 0.5, 0.5] }),
  Fitting: ({ ready }: any) => h('button', { onClick: () => ready(true) }, 'Preview'),
}))
vi.mock('../web/src/components/wearable-icon', () => ({ default: () => null }))
vi.mock('../web/src/helpers/cached-fetch', () => ({ default: vi.fn(), invalidateUrl: vi.fn() }))
vi.mock('../web/src/auth/login-helper', () => ({ changeNetwork: vi.fn(async () => ({ success: true })) }))
vi.mock('ethers', () => ({
  ethers: {
    BrowserProvider: class {
      getNetwork = network
      getSigner = async () => ({ address: 'owner' })
    },
    Contract: class {
      constructor(private address: string) {}
      launchCollection = (id: number, name: string) => launch(this.address, id, name)
      mint = mint
    },
  },
}))

const root = document.createElement('div')

beforeEach(() => {
  const items = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: items.get.bind(items), setItem: items.set.bind(items), removeItem: items.delete.bind(items) })
})

afterEach(() => {
  render(null, root)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.each([137, 1])('deploys to the factory on chain %i', async (chainid) => {
  vi.stubGlobal('ethereum', {})
  network.mockResolvedValue({ chainId: chainid })
  launch.mockResolvedValue({ hash: 'tx', wait: async () => ({ status: 1 }) })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => ({ success: true }) }))
  await deployCollection({ id: 5, name: 'Hats', chainid })
  expect(changeNetwork).toHaveBeenCalledWith(window.ethereum, chainid)
  expect(launch).toHaveBeenCalledWith(collectionChains[chainid].factory, 5, 'Hats')
})

it('stops before minting if the wallet stays on Polygon for an Ethereum collection', async () => {
  vi.stubGlobal('ethereum', {})
  network.mockResolvedValue({ chainId: 137 })
  await expect(mintWearable({ address: 'address', chainid: 1 }, 'hat', 1)).rejects.toThrow('Switch to Ethereum')
  expect(mint).not.toHaveBeenCalled()
})

it.each([0, -1, 1.5, 1_000_001])('rejects %s editions before opening the wallet', async (qty) => {
  await expect(mintWearable({ address: 'address', chainid: 137 }, 'hat', qty)).rejects.toThrow('whole number')
  expect(changeNetwork).not.toHaveBeenCalled()
  expect(mint).not.toHaveBeenCalled()
})

it.each([137, 1])('retries the confirmed transaction on chain %i without minting again', async (chainid) => {
  vi.stubGlobal('ethereum', {})
  network.mockResolvedValue({ chainId: chainid })
  const collection = { address: 'address', chainid }
  mint.mockResolvedValue({ hash: 'tx', wait: async () => ({ status: 1 }) })
  const post = vi
    .fn()
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce({ json: async () => ({ success: true, token_id: 4, issues: 10000 }) })
  vi.stubGlobal('fetch', post)
  const progress = vi.fn()
  await expect(mintWearable(collection, 'hat', 10000, progress)).rejects.toThrow('offline')
  expect(progress.mock.calls.flat()).toEqual(['Waiting for your wallet...', `Waiting for ${collectionChains[chainid].name} confirmation...`, 'Syncing with Voxels...'])
  progress.mockClear()
  expect(await mintWearable(collection, 'hat', 1, progress)).toMatchObject({ token_id: 4, issues: 10000 })
  expect(progress.mock.calls.flat()).toEqual(['Syncing with Voxels...'])
  expect(mint).toHaveBeenCalledWith('owner', 10000, '0x')
  expect(mint).toHaveBeenCalledTimes(1)
  expect(post.mock.calls[1][1].body).toBe(JSON.stringify({ tx: 'tx' }))
})

it('shows the full edition count and never rounds or defaults bad input to one', async () => {
  const collection = { id: 1, owner: 'owner', address: 'address', chainid: 1, type: 'ERC1155' }
  vi.mocked(cachedFetch).mockResolvedValue({ json: async () => ({ collection, collectibles: [{ id: 'hat', name: 'Hat' }] }) } as any)
  await act(async () => render(h(Collection, { id: '1' }), root))
  await vi.waitFor(() => expect(root.querySelector('tr button')?.textContent).toBe('Mint 1 on Ethereum'))
  const input = root.querySelector<HTMLInputElement>('tr input')!
  const button = root.querySelector<HTMLButtonElement>('tr button')!
  const type = (value: string) =>
    act(() => {
      input.value = value
      input.dispatchEvent(new Event('input'))
    })
  for (const value of ['', '0', '1.5', '1e6', '1000001']) {
    type(value)
    expect(button.disabled).toBe(true)
  }
  type('1000000')
  expect(button.disabled).toBe(false)
  expect(button.textContent).toBe(`Mint ${(1_000_000).toLocaleString()} on Ethereum`)
})

it('uploads to the current collection and keeps failed files visible when the first draft arrives', async () => {
  let collectibles: any[] = []
  vi.mocked(cachedFetch).mockImplementation(async (url) => {
    const id = Number(url.split('/')[3])
    return { json: async () => ({ collection: { name: 'Collection ' + id, id, owner: 'owner', chainid: 137, type: 'ERC1155' }, collectibles }) } as any
  })
  const show = (id: string) => act(async () => render(h(Collection, { id }), root))
  await show('1')
  await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('Collection 1'))
  await show('2')
  await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('Collection 2'))
  const post = vi
    .fn()
    .mockRejectedValueOnce(Error('offline'))
    .mockImplementationOnce(async () => {
      const wearable = { id: 'hat', name: 'hat' }
      collectibles = [wearable]
      return { ok: true, json: async () => ({ success: true, wearable }) }
    })
  vi.stubGlobal('fetch', post)
  const input = root.querySelector('input[type=file]')!
  Object.defineProperty(input, 'files', { value: ['fail.vox', 'hat.VOX'].map((name) => new File([], name)) })
  await act(async () => {
    input.dispatchEvent(new Event('change'))
  })
  await vi.waitFor(() => expect(root.querySelector('tr')?.textContent).toContain('hat'))
  expect(post.mock.calls[1][1].body.get('collection_id')).toBe('2')
  expect(root.textContent).toContain('fail.vox - offline')
})

it('keeps authored drafts separate from owned or previously sold wearables', async () => {
  const fit = { position: [0, 0.24, 0], rotation: [0, 15, 0], scaling: [0.6, 0.6, 0.6] }
  const draft = { id: '1', name: 'Hat', author: 'Owner', token_id: null, default_bone: 'head', default_settings: fit }
  const assets = [draft, { ...draft, id: '2', name: 'Boot', token_id: 2 }, { ...draft, id: '3', name: 'Scarf', author: 'other' }]
  vi.mocked(cachedFetch).mockResolvedValue({ json: async () => ({ assets }) } as any)
  const onPick = vi.fn()
  await act(async () => render(h(WearableSelector, { attachment: { bone: 'head' } as any, bone: 'head', onPick }), root))
  await vi.waitFor(() => expect(root.querySelector('h4')?.textContent).toBe('drafts'))
  expect(root.querySelector('ul')?.textContent).toBe('Hat')
  root.querySelector('li')!.click()
  expect(onPick).toHaveBeenCalledWith({ ...fit, bone: 'head', wid: '1', wearable: { id: '1', name: 'Hat' } })
  act(() => root.querySelector('button')!.click())
  expect(root.querySelector('li')).toBeNull()
})

it('reviews before saving, then deploys and retries minting without another upload', async () => {
  vi.mocked(cachedFetch).mockResolvedValue({ json: async () => ({ collections: [], parcels: [{ minted: true }] }) } as any)
  const post = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, collection_id: 7, wearable: { id: 'hat' }, address: 'address', token_id: 2 }) }))
  vi.stubGlobal('fetch', post)
  vi.stubGlobal('ethereum', {})
  network.mockResolvedValue({ chainId: 1 })
  const tx = { hash: 'tx', wait: async () => ({ status: 1 }) }
  launch.mockResolvedValue(tx)
  mint.mockRejectedValueOnce({ code: 'ACTION_REJECTED' }).mockResolvedValue(tx)
  const input = (selector: string) => root.querySelector<HTMLInputElement>(selector)!
  const change = (selector: string, value: string) =>
    act(() => {
      const field = input(selector)
      field.value = value
      field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input'))
    })
  const submit = () =>
    act(async () => {
      root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    })
  await act(async () => render(h(WearableNew, {}), root))
  await vi.waitFor(() => expect(input('#collection-name')).toBeTruthy())
  const picker = input('input[type=file]')
  Object.defineProperty(picker, 'files', { value: [new File([], 'varsity-cap.vox')] })
  act(() => {
    picker.dispatchEvent(new Event('change'))
  })
  act(() => root.querySelector('button')!.click())
  change('#editions', '1000000')
  change('#wearable-description', 'Hand stitched')
  change('#collection-name', 'Club')
  change('#collection-chain', '1')
  expect(input('#wearable-name').value).toBe('Varsity cap')
  expect(input('[type=submit]').disabled).toBe(false)
  await submit()
  expect(post).not.toHaveBeenCalled()
  expect(root.textContent).toContain('Hand stitched')
  expect(root.textContent).toContain('Head /')
  expect(root.textContent).toContain('Deploy collection')
  await submit()
  await vi.waitFor(() => expect(root.textContent).toContain('Confirm mint'))
  await submit()
  await vi.waitFor(() => expect(root.textContent).toContain('cancelled'))
  await submit()
  await vi.waitFor(() => expect(route).toHaveBeenCalledWith('/collections/7/collectibles/2'))
  const calls = post.mock.calls as any[][]
  expect(calls.map(([url]) => url)).toEqual(['/api/collections', '/api/assets/upload', '/api/collections/7/deployed', '/api/wearables/hat/minted'])
  expect(JSON.parse(calls[1][1].body.get('default_settings')).position).toEqual([0, 0.21, 0])
  expect(launch).toHaveBeenCalledWith(collectionChains[1].factory, 7, 'Club')
  expect(mint).toHaveBeenCalledWith('owner', 1_000_000, '0x')
})
