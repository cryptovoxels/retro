import { afterEach, expect, it, vi } from 'vitest'
import { guestLink, shareLink } from '../../common/helpers/guest-pass-client'
import { guestQuery, showboxFanSharePlayQuery } from '../../common/helpers/parcel-helper'
import { getCoordsFromURL } from '../../src/utils/helpers'

afterEach(() => vi.unstubAllGlobals())

const fan = 'https://example.test/play?show=stage'
const reply = (data: object, status = 200) => ({ ok: status === 200, status, json: async () => ({ success: true, ...data }) })

it('marks audience links as watch-only even for a previous guest', () => {
  const parcel = { x1: 3373, x2: 3385, z1: -1665, z2: -1655, y1: 0, y2: 10 }
  const screen = { position: [-7.76, 2.81, 0.33], rotation: [0, -Math.PI / 2, 0], scale: [4.3, 2.15, 0] }
  const query = new URLSearchParams(showboxFanSharePlayQuery(parcel, screen, 'stage'))
  expect(query.get('watch')).toBe('1')
  expect(query.get('show')).toBe('stage')
  // The backdrop at this venue blocks the stage beyond 3378E.
  expect(query.get('portrait')).toBe('W@3378E,1659.5S')
  expect(query.has('guest_pass')).toBe(false)
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 844)
  expect(getCoordsFromURL(query.toString())).toBe(query.get('portrait'))
  vi.stubGlobal('innerWidth', 1366)
  expect(getCoordsFromURL(query.toString())).toBe(query.get('coords'))
})

it('keeps the guest session when switching from the camera preview to the world', () => {
  const member = new URLSearchParams(guestQuery('here', 'stage', false, 'invite'))
  expect(member.get('guest_pass')).toBe('invite')
  expect(member.has('host')).toBe(false)
  expect(member.has('watch')).toBe(false)
  const anonymous = new URLSearchParams(guestQuery('here', 'stage', true))
  expect(anonymous.has('guest_pass')).toBe(false)
  expect(anonymous.has('guest_fresh')).toBe(false)
  expect(anonymous.get('ui')).toBe('off')
  expect(anonymous.get('show')).toBe('stage')
})

it('reuses the active invite and skips revoked ones', async () => {
  const fetch = vi.fn().mockResolvedValue(reply({ passes: [{ token: 'old', revoked_at: 'yesterday' }, { token: 'new' }] }))
  vi.stubGlobal('fetch', fetch)
  expect(await guestLink(12, 'stage')).toBe(location.origin + '/live/new?light=1')
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('does not create an invite after a failed lookup', async () => {
  const fetch = vi.fn().mockResolvedValue(reply({}, 403))
  vi.stubGlobal('fetch', fetch)
  expect(await guestLink(12, 'stage')).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('recovers when another tab creates the invite first', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(reply({ passes: [] }))
    .mockResolvedValueOnce(reply({}, 400))
    .mockResolvedValueOnce(reply({ passes: [{ token: 'new' }] }))
  vi.stubGlobal('fetch', fetch)
  expect(await guestLink(12, 'stage')).toBe(location.origin + '/live/new?light=1')
  expect(fetch.mock.calls.map(([, opts]) => opts.method || 'GET')).toEqual(['GET', 'POST', 'GET'])
})

it('sends a single URL and leaves the clipboard alone on cancel', async () => {
  const share = vi.fn().mockRejectedValue({ name: 'AbortError' })
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { share, clipboard: { writeText } })
  await shareLink(fan, 'fan')
  expect(share.mock.calls[0][0].url).toBe(fan)
  expect(share.mock.calls[0][0].text).not.toContain(fan)
  expect(writeText).not.toHaveBeenCalled()
})

it('copies the link if native sharing fails', async () => {
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { share: vi.fn().mockRejectedValue({ name: 'NotAllowedError' }), clipboard: { writeText } })
  expect(await shareLink(fan, 'fan')).toBe('copied')
  expect(writeText).toHaveBeenCalledWith(fan)
})

it('offers manual copy without claiming success when the clipboard is blocked', async () => {
  const prompt = vi.fn()
  vi.stubGlobal('prompt', prompt)
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) } })
  expect(await shareLink(fan)).toBeUndefined()
  expect(prompt).toHaveBeenCalledWith('Copy this link', fan)
})
