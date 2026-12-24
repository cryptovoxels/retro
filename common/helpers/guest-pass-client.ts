// Client helpers for anonymous showbox guest links.

import Cookies from 'js-cookie'
import { decodeJwt } from 'jose'

export function inviteUrl(token: string) {
  return `${location.origin}/live/${token}?light=1`
}

// Never create a pass after a failed lookup. Another tab may have created one first.
export async function guestLink(parcelId: number | string, uuid: string, create = true): Promise<string | null> {
  const path = `/api/parcels/${parcelId}/guest-passes`
  const opts = { credentials: 'include', cache: 'no-store' } as const
  try {
    const list = await fetch(`${path}?feature_uuid=${encodeURIComponent(uuid)}`, opts)
    if (!list.ok) return null
    const data = await list.json()
    if (!data.success || !Array.isArray(data.passes)) return null
    let token = data.passes.find((p: any) => !p.revoked_at)?.token
    if (!token && create) {
      const res = await fetch(path, { ...opts, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feature_uuid: uuid }) })
      if (res.status === 400) return guestLink(parcelId, uuid, false)
      if (!res.ok) return null
      const made = await res.json()
      if (made.success) token = made.pass?.token
    }
    return token ? inviteUrl(token) : null
  } catch {
    return null
  }
}

export async function shareLink(url: string, kind?: 'fan' | 'guest') {
  if (kind && navigator.share) {
    const text = kind === 'guest' ? 'Join my show on camera in voxels' : 'Going live in voxels - Teleport in!'
    try {
      await navigator.share({ title: 'voxels show', text, url })
      return
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return
    }
  }
  try {
    await navigator.clipboard.writeText(url)
    return 'copied'
  } catch {
    window.prompt('Copy this link', url)
  }
}

export function clearSyntheticGuestClientName(setName: (name: string | undefined) => void) {
  setName(undefined)
  try {
    const app = (window as any).app
    if (app?.avatarRef && typeof app.avatarRef === 'object') {
      app.avatarRef = { ...app.avatarRef, name: '' }
    }
    const av = (window as any).persona?.avatar as { _description?: { name?: string } } | undefined
    if (av?._description) av._description.name = ''
  } catch {}
}

export function consumeGuestFreshFromUrl(setName: (name: string | undefined) => void): boolean {
  try {
    const u = new URL(window.location.href)
    if (u.searchParams.get('guest_fresh') !== '1') return false
    u.searchParams.delete('guest_fresh')
    const qs = u.searchParams.toString()
    window.history.replaceState(window.history.state, '', u.pathname + (qs ? `?${qs}` : '') + u.hash)
    clearSyntheticGuestClientName(setName)
    return true
  } catch {
    return false
  }
}

// Re-issue anon guest jwt before the 1h cookie expires mid-stream
export async function maybeRefreshGuestJwt() {
  try {
    const app = (window as any).app
    const key = app?.state?.key || Cookies.get('jwt')
    if (!key) return
    const payload = decodeJwt(key) as { exp?: number; guest_pass?: string }
    if (!payload.guest_pass) return
    const exp = payload.exp ? payload.exp * 1000 : 0
    if (!exp || exp - Date.now() > 10 * 60 * 1000) return
    const r = await fetch(`/api/guest/${encodeURIComponent(payload.guest_pass)}/refresh`, { method: 'POST', credentials: 'include' })
    if (!r.ok) return
    const data = await r.json()
    if (data.jwt && app?.state) app.state.key = data.jwt
  } catch {}
}
