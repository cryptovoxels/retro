// Must be the first import
if (process.env.NODE_ENV === 'development') {
  // Must use require here as import statements are only allowed
  // to exist at top-level.
  // require('preact/debug')
  new EventSource('http://localhost:9200/esbuild').addEventListener('change', () => location.reload())
}

import { Component, render } from 'preact'
import { route, Route, Router, type RouterOnChangeArgs } from 'preact-router'

import EditAccount from '../account/edit'
import { Login } from './auth/login'
import Devices from './auth/devices'
import RadioPage from './components/radio-page'
import ParcelPage from './parcel'
import Home from './home'
import Explore from './explore'
import Grant from './account-grant'
import { Client } from './client'
import { isLookPath, playUrl } from '../../common/helpers/ui-helpers'
import { isPlayPath, isSpacePlayPath, naviportHere, notifyUrlChange } from './helpers/coords-nav'
import { track, trackPage } from './helpers/umami'
import WebHeader from './web-header'
import { isMobile, isOculusQuest, wantsNoUI } from '../../common/helpers/detector'

import { useEffect, useLayoutEffect, useState } from 'preact/hooks'
import { JSXInternal } from 'preact/src/jsx'
import { ensureRadio } from './radio/global'
import { app, AppEvent } from './state'
import { AppRoutes } from './app-routes'
import { applyTheme } from '../../common/helpers/theme'
import { broadcastLiveStartedAt, broadcastShowboxUuid, clearPageTool, isPageTool, pageToolEl, currentOrNearestParcel, currentParcel, restoreShowbox, uiPane, worldUi } from '../../src/store'
import { ShowboxBroadcastPane } from './showbox-broadcast-pane'

applyTheme()

// in-world moves only change ?coords, so count each parcel entered as a pageview
currentParcel.subscribe((p) => p && trackPage(`/parcels/${p.id}`))

class MainApp extends Component {
  componentDidMount() {
    app.on(AppEvent.Login, (_isNewUser, restored) => {
      if (!restored) track('login')
      this.forceUpdate()
    })
    app.on(AppEvent.Logout, () => {
      track('logout')
      this.forceUpdate()
    })
  }

  render() {
    return this.props.children
  }
}

;(history as any)['oldPushState'] = history.pushState
history.pushState = function () {
  const url = arguments && arguments[2]
  const previousPath = document.location.pathname
  let path

  if (url) {
    path = url.replace(/\?.+/, '')
  }

  ;(history as any)['oldPushState'].apply(this, arguments as any)

  notifyUrlChange()

  // Only scroll to top if base URL changes, not query string
  if (path !== previousPath) {
    scrollTo(0, 0)
  }
}

function fanLink(url: string) {
  const { pathname, searchParams: q } = new URL(url, location.href)
  // Old fan links predate watch=1. Only collapse the menus, never infer publish access here.
  return isPlayPath(pathname) && !!q.get('show') && (q.get('watch') === '1' || (q.get('isolate') === 'true' && !q.has('host') && !q.has('guest_pass') && !q.has('guest_fresh')))
}

const Main = () => {
  // Have server handle path="/parcels/:id/:visit"
  function handleRoute(e: RouterOnChangeArgs) {
    if (/^\/parcels\/\d+\/visit$/.test(e.url)) {
      window.location.href = e.url
    }

    clearPageTool()

    const path = e.url.split('?')[0]
    trackPage(path)
    if (path === '/shop') track('visit_shop')

    // A fresh visit or shared place opens the world. Home still opens Explore.
    if (mobile && !fallback && path === '/') setClosed(!e.previous || !!new URL(e.url, location.href).searchParams.get('coords'))
    else if (!fallback && isPlayPath(path)) {
      if (isLookPath(currentPath)) history.replaceState({ lookClosed: true }, '')
      setClosed(collection || !!history.state?.lookClosed || fanLink(e.url))
    } else if (path !== currentPath) setClosed(false)
    setCurrentPath(path)

    app.send({ type: 'navigate', data: e.url })
  }

  const [currentPath, setCurrentPath] = useState(window.location.pathname)
  const collection = currentPath.startsWith('/collections/')
  const quest = isOculusQuest() && currentPath !== '/pair'
  const mobile = isMobile() && !quest
  const [closed, setClosed] = useState(() => (mobile && currentPath === '/') || (isPlayPath(currentPath) && !!history.state?.lookClosed) || fanLink(location.href))
  const [engaged, setEngaged] = useState(false)
  const [failed, setFailed] = useState(false)
  const noUI = isPlayPath(currentPath) && wantsNoUI()
  const fallback = mobile && failed && !noUI
  const lightBroadcast = currentPath.startsWith('/golive/broadcast')
  const dock = broadcastShowboxUuid.value
  const restore = restoreShowbox.value
  const broadcast = dock && !restore
  const play = !broadcast && !fallback && isPlayPath(currentPath) && !isPageTool(uiPane.value)
  const watching = play && closed && fanLink(location.href)
  const hidePage = !broadcast && (quest || noUI || (closed && !isPageTool(uiPane.value)))
  const floor = mobile && !failed && !noUI && !isPageTool(uiPane.value) && ((currentPath === '/' && closed) || play || isSpacePlayPath(currentPath))

  useLayoutEffect(() => {
    const sheet = document.querySelector<HTMLLinkElement>('link[data-showbox]')
    if (!sheet) return
    const href = lightBroadcast ? sheet.dataset.showbox : sheet.dataset.app
    if (href && sheet.getAttribute('href') !== href) sheet.href = href
  }, [lightBroadcast])

  useEffect(() => {
    ensureRadio()
    const playWorld = () => {
      setEngaged(true)
      if (isLookPath()) route(playUrl(), true)
    }
    const explore = () => setClosed(false)
    app.on(AppEvent.CanvasEngaged, playWorld)
    if (mobile) app.on(AppEvent.Exploring, explore)
    return () => {
      app.removeListener(AppEvent.CanvasEngaged, playWorld)
      if (mobile) app.removeListener(AppEvent.Exploring, explore)
    }
  }, [])

  const travel = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[href]')
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return
    const url = new URL(link.href)
    if (url.origin !== location.origin || url.pathname !== '/play' || !url.searchParams.get('coords')) return
    e.preventDefault()
    void naviportHere(url.href)
    route(url.pathname + url.search)
  }

  return (
    <MainApp>
      <main
        onClick={travel}
        class={[quest && 'quest', mobile && 'mobile', lightBroadcast && 'showbox-light-shell', play && 'play', watching && 'watching', floor && 'floor', fallback && 'world-error'].filter(Boolean).join(' ') || undefined}
      >
        {!lightBroadcast && !quest && !noUI && (
          <WebHeader
            path={currentPath}
            mini={closed || (play && engaged)}
            expand={() => {
              setClosed(false)
              setEngaged(false)
            }}
          />
        )}

        {!lightBroadcast && (
          <Client
            path={currentPath}
            floor={floor}
            onBootError={() => {
              setFailed(true)
              if (mobile || watching) setClosed(false)
            }}
          />
        )}

        {restore && (
          <button type="button" class="showbox-restore" onClick={restore}>
            {broadcastLiveStartedAt.value ? 'live - ' : ''}open Showbox
          </button>
        )}
        <div hidden={hidePage} class={[worldUi.value && play && engaged ? 'page mini' : 'page', (noUI && !broadcast) || (play && engaged) ? 'play' : ''].join(' ')}>
          {dock && <ShowboxBroadcastPane key={dock} />}
          <div class="page-route" hidden={!!broadcast}>
            {!lightBroadcast && !quest && !fallback && (
              <button
                class="closer"
                onClick={() => {
                  if (isLookPath(currentPath)) route(playUrl(), true)
                  else if (collection || (mobile && /^\/(chat|map|shop|settings|parcels\/\d+)\/?$/.test(currentPath))) {
                    route(playUrl())
                  } else setClosed(true)
                }}
              >
                close
              </button>
            )}
            <Router onChange={handleRoute}>
              {quest && <Route default component={() => null} />}
              {!quest && AppRoutes()}
              {!quest && <RadioPopout path="/radio" />}
              {!quest && <Play path="/play" engaged={engaged || noUI || watching} />}
              {!quest && <AccountRoutes path="/account/:path*" />}
              {!quest && <AccountRoutes path="/pair" />}
            </Router>
          </div>
          {!quest && <PageMini />}
          <div
            class="page-tool"
            hidden={!!broadcast}
            ref={(el) => {
              if (pageToolEl.value !== el) pageToolEl.value = el
            }}
          />
        </div>
      </main>
    </MainApp>
  )
}

// collapsed .page content, updated on parcel change
function PageMini() {
  const parcel = currentOrNearestParcel.value
  return <div class="page-mini">{parcel ? <ParcelPage mini parcel={parcel as any} /> : null}</div>
}

// Popped-out radio window (window.open('/radio'))
function RadioPopout(_props: { path?: string }) {
  return (
    <div class="radio-popout">
      <RadioPage />
    </div>
  )
}

function Play({ engaged }: { path?: string; engaged: boolean }) {
  return engaged ? null : <Explore />
}

function hydrate(vnode: JSXInternal.Element, parent: HTMLElement) {
  let replace = parent.firstElementChild ?? undefined
  // SSR dumps route fragments as body siblings (live-hero + columns). Main adds <main>.
  // Nuke all of them or the leftovers stack under the client tree.
  if (replace && replace.tagName !== 'MAIN') {
    while (parent.firstElementChild) parent.firstElementChild.remove()
    replace = undefined
  }
  return render(vnode, parent, replace)
}

hydrate(<Main />, document.body)

function AccountRoutes(props: { path?: string }) {
  const [_, setSignedIn] = useState<boolean>(app.signedIn)

  const onAppSignInSignOut = () => {
    setSignedIn(app.signedIn)

    const queryString = window.location.search
    const urlParams = new URLSearchParams(queryString)
    const redirect = urlParams.get('redirect')
    if (props.path === '/pair' || !app.signedIn || !redirect) {
      return
    }
    const path = redirect.split('?')[0]
    if (!path.match(/\/[a-z0-9\/]+$/)) {
      console.warn('Can only allow local redirect URLs')
      return
    }
    if (!path.match('//') || redirect.match(':')) {
      // bad url? todo - parse the redirect url better
      console.warn('bad redirection url')
    }
    console.debug(`redirecting to ${redirect}`)
    window.location.replace(`${redirect}`)
  }

  useEffect(() => {
    app.on(AppEvent.Logout, onAppSignInSignOut)
    app.on(AppEvent.Login, onAppSignInSignOut)

    return () => {
      app.removeListener(AppEvent.Logout, onAppSignInSignOut)
      app.removeListener(AppEvent.Login, onAppSignInSignOut)
    }
  }, [])

  if (!app.signedIn) {
    return <Login reason={props.path === '/pair' ? 'pair a device' : undefined} />
  }
  if (props.path === '/pair') return <Devices key={app.state.wallet} />

  return (
    <Router>
      <Route path="/account/edit" component={EditAccount} />
      <Route path="/account/grant" component={Grant} />
      <Route path="/account/:tab?" component={Home} />
    </Router>
  )
}
