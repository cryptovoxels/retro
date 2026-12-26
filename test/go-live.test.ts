import { expect, test, vi } from 'vitest'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import GoLive from '../web/account/go-live'
import cachedFetch from '../web/src/helpers/cached-fetch'

vi.mock('../web/src/state', () => ({ app: { signedIn: true, wallet: 'test', on: vi.fn(), removeListener: vi.fn() }, AppEvent: {} }))
vi.mock('../web/src/auth/login', () => ({ Login: () => null }))
vi.mock('../web/src/utils', () => ({ fetchOptions: () => ({}) }))
vi.mock('../web/src/helpers/cached-fetch', () => ({ default: vi.fn() }))

test('go live finds owned and shared venues after parcel 40 without reloading known features', async () => {
  const box = { type: 'showbox', uuid: 'stage' }
  const venue = { id: 41, name: 'Music hall', x1: 0, x2: 10, z1: 0, z2: 10, y1: 0 }
  const parcels = Array.from({ length: 40 }, (_, id) => ({ id: id + 1, content: { features: [] } }))
  const responses: Record<string, any> = {
    '/api/wallet/test/parcels.json': { parcels: [...parcels, { ...venue, content: { features: [box] } }] },
    '/api/wallet/test/contributing-parcels.json': { parcels: [venue, { id: 42 }] },
    '/api/parcels/42.json': { parcel: { ...venue, id: 42, name: 'Gallery', features: [{ ...box, uuid: 'gallery' }] } },
  }
  vi.mocked(cachedFetch).mockImplementation(async (url) => ({ json: async () => responses[url] }) as any)
  const root = document.createElement('div')
  try {
    await act(async () => {
      render(h(GoLive, {}), root)
    })
    await vi.waitFor(() => expect(root.querySelectorAll('h2')).toHaveLength(2))
    expect(cachedFetch).toHaveBeenCalledTimes(3)
    expect(Array.from(root.querySelectorAll('h2'), (el) => el.textContent)).toEqual(['Gallery (collab)', 'Music hall'])
    expect(root.querySelector('a.primary')?.getAttribute('href')).toBe('/golive/broadcast?parcel=42&show=gallery&host=1')
    expect(root.querySelector('a:not(.primary)')?.getAttribute('href')).toContain('show=gallery&host=1')
  } finally {
    render(null, root)
  }
})
