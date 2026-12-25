import { createRef, h, render } from 'preact'
import { act } from 'preact/test-utils'
import { renderView, stubFetch } from './view-helper'
import { expect, test } from 'vitest'
import Explore from '../web/src/explore'
import Radar from '../web/src/components/radar'

test('explore renders the sidebar', async () => {
  stubFetch({})

  const root = await renderView('explore', h(Explore, {}), 'section.explorer summary')
  expect(root.querySelector('h1')).toBeNull()
  const popular = [...root.querySelectorAll('details')].find((el) => el.querySelector('summary')?.textContent === 'popular')
  expect(popular?.hasAttribute('open')).toBe(false)
})

test('live shows sit above people and disappear when the last show ends', async () => {
  const root = document.createElement('div')
  const radar = createRef<Radar>()
  render(h(Radar, { ref: radar } as any), root)
  const receive = (msg: object) => act(() => radar.current!.es!.onmessage!(new MessageEvent('message', { data: JSON.stringify(msg) })))
  const show = { room: 'parcel-7', name: 'The Loft', query: 'coords=W%405E%2C10N&show=stage&watch=1' }
  await receive({ type: 'snapshot', users: [], shows: [show] })
  const link = root.querySelector('a')!
  expect(link.textContent).toContain('The Loft')
  expect(link.getAttribute('href')).toBe(`/play?${show.query}`)
  await receive({ type: 'move', uuid: 'a', avatar: 'sam', parcel: null })
  await receive({ type: 'shows', shows: [show, { ...show, room: 'parcel-8', name: 'Gallery' }] })
  expect(root.querySelectorAll('ul[aria-label] a')).toHaveLength(2)
  expect(root.querySelector('ul + details summary')?.textContent).toBe('people online')
  await receive({ type: 'shows', shows: [] })
  expect(root.querySelector('ul[aria-label]')).toBeNull()
  expect(root.textContent).toContain('sam')
  render(null, root)
})
