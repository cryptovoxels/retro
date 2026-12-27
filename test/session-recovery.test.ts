import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Cookies from 'js-cookie'
import { AppEvent, Appstate } from '../web/src/state'

const token = 'e30.' + btoa(JSON.stringify({ wallet: '0xABC' })) + '.test'
const fetchMock = vi.fn()
const accepted = () => Response.json({ success: true })
const profile = () => Response.json({ avatar: { name: 'Flo' } })
const tabs: Appstate[] = []

function openTab() {
  const tab = new Appstate()
  tabs.push(tab)
  return tab
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { removeItem: vi.fn() })
  vi.stubGlobal('fetch', fetchMock.mockReset())
  vi.spyOn(Appstate.prototype, 'subscribeLastOnline').mockImplementation(() => {})
  Cookies.set('jwt', token)
})

afterEach(() => {
  for (const tab of tabs.splice(0)) window.removeEventListener('storage', tab.onStorage)
  Cookies.remove('jwt')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('a visitor with no saved session makes no requests', async () => {
  Cookies.remove('jwt')
  expect((await openTab().getState()).wallet).toBeNull()
  expect(fetchMock).not.toHaveBeenCalled()
})

test('a disconnected device signs out on its next heartbeat', async () => {
  const paired = 'e30.' + btoa(JSON.stringify({ wallet: '0xABC', device: 'quest' })) + '.test'
  Cookies.set('jwt', paired)
  fetchMock
    .mockResolvedValueOnce(accepted())
    .mockResolvedValueOnce(profile())
    .mockResolvedValue(new Response(null, { status: 401 }))
  const tab = openTab()
  await tab.getState()
  expect(tab.signedIn).toBe(true)
  tab.updateLastOnline()
  await Promise.resolve()
  expect(tab.signedIn).toBe(false)
  expect(Cookies.get('jwt')).toBeUndefined()
  expect(fetchMock).toHaveBeenCalledWith('/api/devices/quest', expect.objectContaining({ method: 'DELETE' }))
})

test('a saved wallet is unavailable until ping confirms it and only one profile is requested', async () => {
  fetchMock.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(profile())
  const tab = openTab()
  expect(tab.signedIn).toBe(false)
  expect((await tab.getState()).name).toBe('Flo')
  expect(tab.wallet).toBe('0xabc')
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

test.each([
  () => Promise.reject(new Error('offline')),
  () => Promise.reject(new DOMException('aborted', 'AbortError')),
  () => new Response('offline', { status: 503 }),
  () => Response.json({ success: false }, { status: 503 }),
  () => new Response('<html>'),
])('inconclusive ping keeps the session private and retryable', async (fail) => {
  fetchMock.mockImplementationOnce(fail)
  const tab = openTab()
  const logout = vi.fn()
  tab.on(AppEvent.Logout, logout)
  expect((await tab.getState()).wallet).toBeNull()
  expect(tab.state.key).toBeFalsy()
  expect(logout).not.toHaveBeenCalled()
  expect(Cookies.get('jwt')).toBe(token)
  fetchMock.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(profile())
  expect((await openTab().getState()).name).toBe('Flo')
})

test.each([() => Promise.reject(new Error('offline')), () => new Response('<html>'), () => new Response('', { status: 503 })])('profile failure settles loading and allows retry and reload in another tab', async (fail) => {
  fetchMock.mockResolvedValueOnce(accepted()).mockImplementationOnce(fail)
  const tab = openTab()
  const logout = vi.fn()
  tab.on(AppEvent.Logout, logout)
  const state = await tab.getState()
  expect(state.loading).toBe(false)
  expect(tab.signedIn).toBe(true)
  expect(Cookies.get('jwt')).toBe(token)
  expect(logout).not.toHaveBeenCalled()
  fetchMock.mockResolvedValueOnce(profile()).mockResolvedValueOnce(accepted()).mockResolvedValueOnce(profile())
  await tab.loadAvatar()
  expect(tab.state.name).toBe('Flo')
  expect((await openTab().getState()).name).toBe('Flo')
})

test.each([200, 401, 403])('an explicit rejection clears the saved session (%i)', async (status) => {
  fetchMock.mockResolvedValueOnce(Response.json({ success: false }, { status }))
  const tab = openTab()
  const logout = vi.fn()
  tab.on(AppEvent.Logout, logout)
  expect((await tab.getState()).wallet).toBeNull()
  expect(Cookies.get('jwt')).toBeUndefined()
  expect(logout).toHaveBeenCalledTimes(1)
})

test('a late ping cannot restore a session after manual logout', async () => {
  fetchMock.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(profile())
  const tab = openTab()
  tab.signout()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(tab.signedIn).toBe(false)
  expect(Cookies.get('jwt')).toBeUndefined()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('a late rejection cannot remove a different login from another tab', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ success: false }))
  const tab = openTab()
  Cookies.set('jwt', 'replacement')
  expect((await tab.getState()).wallet).toBeNull()
  expect(Cookies.get('jwt')).toBe('replacement')
})
