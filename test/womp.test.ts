import { h, render } from 'preact'
import { renderView, stubFetch } from './view-helper'
import { expect, test, vi } from 'vitest'
import Womp from '../web/src/womp'
import { WompGrid } from '../web/src/tiles/womp-tile'
import Teleport from '../web/src/components/teleport'
import { naviportHere } from '../web/src/helpers/coords-nav'
import { act } from 'preact/test-utils'

vi.mock('../web/src/helpers/coords-nav', async (original) => ({ ...(await original<any>()), naviportHere: vi.fn() }))

test('womp shows the photo and who took it', async () => {
  stubFetch({
    '/api/womps/9.json': {
      success: true,
      womp: { id: 9, image_url: 'https://example.com/womp.jpg', author: { name: 'ben', owner: '0x1234' }, parcel_id: 42, parcel_name: 'the pier', created_at: '2026-09-01T00:00:00Z', coords: 'N@1E,2N', content: 'sunset' },
    },
  })

  const root = await renderView('womp', h(Womp, { id: '9' }), 'img.womp')
  expect(root.querySelector('img.womp')!.getAttribute('src')).toBe('https://example.com/womp.jpg')
  expect(root.querySelector('a[href="/parcels/42"]')!.textContent).toBe('the pier')
  expect(naviportHere).not.toHaveBeenCalled()
  root.querySelector<HTMLButtonElement>('button.womp-preview + button')!.click()
  expect(naviportHere).toHaveBeenCalledWith('N@1E,2N', undefined)
})

test('Explore browses the current gallery and only visits the selected womp on request', async () => {
  vi.clearAllMocks()
  const womps: any[] = [
    { id: 7, image_url: '/7.jpg', coords: '1E,2N', content: 'pier' },
    { id: 4, image_url: '/4.jpg', coords: '5E,6N', space_id: 'space-one', content: 'sunset' },
  ]
  const root = document.createElement('div')
  const proto = HTMLDialogElement.prototype
  const original = { showModal: proto.showModal, close: proto.close }
  proto.showModal = function () {
    this.open = true
  }
  proto.close = function () {
    this.dispatchEvent(new Event('close'))
  }
  try {
    render(h(Teleport, { children: h(WompGrid, { womps, className: 'wrap-grid' }) }), root)
    const router = vi.fn()
    root.addEventListener('click', router)
    await act(() => root.querySelector('img')!.click())
    expect(router).not.toHaveBeenCalled()
    const dialog = root.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('img')!.getAttribute('src')).toBe('/7.jpg')
    await act(() => dialog.querySelector<HTMLButtonElement>('[aria-label="Previous womp"]')!.click())
    expect(dialog.textContent).toContain('sunset')
    await act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(dialog.textContent).toContain('pier')
    await act(() => dialog.querySelector<HTMLButtonElement>('[aria-label="Next womp"]')!.click())
    expect(naviportHere).not.toHaveBeenCalled()
    await act(() => dialog.querySelector<HTMLButtonElement>('.caption button')!.click())
    expect(naviportHere).toHaveBeenCalledWith('5E,6N', 'space-one')
    expect(root.querySelector('dialog')).toBeNull()
  } finally {
    render(null, root)
    Object.assign(proto, original)
  }
})
