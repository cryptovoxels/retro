import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import WearableSelector from '../web/src/costumer/wearable-selector'
import cachedFetch from '../web/src/helpers/cached-fetch'

vi.mock('../web/src/state', () => ({ app: { state: { wallet: '0xabc' } } }))
vi.mock('../web/src/components/wearable-icon', () => ({ default: () => null }))
vi.mock('../web/src/helpers/cached-fetch', () => ({ default: vi.fn() }))

it('shows all and only held items across slots, even if Free finishes loading later', async () => {
  const held = { id: '1', name: 'Watch', is_owned: true, quantity: 1 }
  const assets = [
    held,
    { ...held, id: '2', name: 'Boot', default_bone: 'LeftFoot', is_free: true },
    { ...held, id: '3', name: 'Sold', quantity: 0 },
    { id: '4', name: 'Free hat', is_free: true, quantity: 1 },
    { id: '5', name: 'My design', author: '0xabc', quantity: 1 },
  ]
  let finish!: (response: any) => void
  const free = new Promise<any>((resolve) => {
    finish = resolve
  })
  vi.mocked(cachedFetch)
    .mockResolvedValueOnce({ json: async () => ({ assets }) } as any)
    .mockReturnValueOnce(free)
  const root = document.createElement('div')
  const show = (bone: string) => render(h(WearableSelector, { attachment: {} as any, bone, onPick: vi.fn() }), root)
  const names = () => Array.from(root.querySelectorAll('li'), (el) => el.textContent)
  try {
    act(() => show('head'))
    await vi.waitFor(() => expect(names()).toEqual(['Watch', 'Boot']))
    const input = root.querySelector('input')!
    input.value = 'boot'
    act(() => {
      input.dispatchEvent(new Event('input'))
    })
    await act(async () => show('spine'))
    expect(names()).toEqual(['Boot'])
    const [owned, available] = root.querySelectorAll('button')
    act(() => available.click())
    act(() => owned.click())
    await act(async () => {
      finish({ json: async () => ({ wearables: [assets[3]] }) })
      await free
    })
    expect(names()).toEqual(['Watch', 'Boot'])
    act(() => available.click())
    expect(names()).toEqual(['Free hat'])
  } finally {
    render(null, root)
  }
})
