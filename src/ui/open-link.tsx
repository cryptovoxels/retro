import { render } from 'preact'
import { route } from 'preact-router'
import { exitPointerLock, openDialog } from '../../common/helpers/ui-helpers'
import { getCoordsFromURL, isURL } from '../utils/helpers'
import { readNftUrl } from '../../common/helpers/nft-url'
import { opensea } from '../utils/proxy'
import showNftView from './html-ui/nft-view'
import { truncate } from '../../web/src/lib/string-utils'

export default async function openLink(url: string) {
  if (!isURL(url)) return
  const link = new URL(url)
  if (link.protocol !== 'https:' && link.protocol !== 'http:') return
  const host = link.hostname
  const xr = window.connector?.controls?.xr
  const local = /^(www\.|retro\.)?(crypto)?voxels\.com$/.test(link.host) && !link.pathname.startsWith('//')
  if (local && xr?.active && link.pathname === '/play' && link.searchParams.get('coords')) {
    window.persona.teleport(link.pathname + link.search)
    return
  }
  if (local && !xr?.active) {
    exitPointerLock()
    if (link.pathname.startsWith('/collections/')) {
      const coords = window.connector?.controls.getCoords() || getCoordsFromURL()
      if (coords) link.searchParams.set('coords', coords)
      else link.searchParams.delete('coords')
    }
    if (!route(link.pathname + link.search + link.hash)) location.assign(link.href)
    return
  }

  const nft = (xr?.active || host === 'objkt.com' || host === 'www.objkt.com') && readNftUrl(url)
  if (nft) {
    const asset = await opensea(nft.contract, nft.token, nft.chain).catch(() => null)
    if (asset) {
      showNftView({ asset })
      return
    }
  }

  if (xr?.browser(link.host, link.href, () => openLink(url))) return
  const { el, close } = openDialog('open-link')
  const path = truncate(link.pathname, 48)
  const more = link.href !== `https://${link.host}${path}`
  el.setAttribute('aria-labelledby', 'link-prompt')
  el.oncancel = close

  render(
    <>
      <div>
        <div id="link-prompt">
          Open in a new tab?
          <strong>{link.host}</strong>
        </div>
        {path !== '/' && <code>{path}</code>}
        {more && (
          <details onToggle={(e) => e.currentTarget.open && e.currentTarget.scrollIntoView({ block: 'nearest' })}>
            <summary>Show full link</summary>
            <code>{link.href}</code>
          </details>
        )}
      </div>
      <div class="actions">
        <button autoFocus>Cancel</button>
        <a href={link.href} target="_blank" rel="noopener noreferrer">
          Open site
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
            <path fill="currentColor" d="M3 1h12v12h-3V6h-2v2H8v2H6v2H4v2H1v-3h2V9h2V7h2V5h2V4H3Z" />
          </svg>
        </a>
      </div>
    </>,
    el,
  )
  el.showModal?.()
}
