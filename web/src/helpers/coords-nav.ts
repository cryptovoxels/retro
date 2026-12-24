import { decodeCoords } from '../../../common/helpers/utils'
import { getCoordsFromURL } from '../../../src/utils/helpers'
import { spaceW } from '../../../src/utils/space-w'

export function getCoords() {
  if (typeof location === 'undefined') return ''
  return getCoordsFromURL() || ''
}

export function isPlayPath(path?: string) {
  const p = (path || (typeof location !== 'undefined' ? location.pathname : '')).split('?')[0]
  return p === '/play'
}

export function isSpacePlayPath(path?: string) {
  const p = (path || (typeof location !== 'undefined' ? location.pathname : '')).split('?')[0]
  return /^\/spaces\/[^/]+\/play$/.test(p)
}

export function isSpacePath(path?: string) {
  return !!getSpaceIdFromPath(path)
}

export function getSpaceIdFromPath(path?: string): string | null {
  const p = (path || (typeof location !== 'undefined' ? location.pathname : '')).split('?')[0]
  const m = p.match(/^\/spaces\/([^/]+)(?:\/play)?$/)
  return m ? m[1] : null
}

export function isWorldRoute(path?: string) {
  const p = (path || (typeof location !== 'undefined' ? location.pathname : '')).split('?')[0]
  return !p.startsWith('/spaces/')
}

export function notifyUrlChange() {
  window.dispatchEvent(new Event('urlchange'))
}

export function notifyParcelChange() {
  window.dispatchEvent(new Event('parcelchange'))
}

export function getParcelIdFromPath(path?: string): number | null {
  const p = (path || (typeof location !== 'undefined' ? location.pathname : '')).split('?')[0]
  const m = p.match(/^\/parcels\/(\d+)$/)
  if (!m) return null
  const id = parseInt(m[1], 10)
  return Number.isFinite(id) ? id : null
}

let travel = 0

export async function naviportHere(urlOrCoords: string, spaceId?: string) {
  let c = urlOrCoords
  if (urlOrCoords.includes('coords=')) {
    try {
      c = getCoordsFromURL(new URL(urlOrCoords, location.origin).search.slice(1)) || ''
    } catch {
      return
    }
  }
  if (!c && !spaceId) return
  const request = ++travel
  try {
    const { worldBoot } = await import('../client')
    await worldBoot()
    if (request !== travel) return
    await window.grid?.switchWorld(spaceId ? spaceW(spaceId) : 0, spaceId)
    if (request === travel && c) window.persona?.teleport(decodeCoords(c), false)
  } catch (e) {
    console.error(e)
  }
}
