import { signal } from '@preact/signals'
import { EventEmitter } from 'events'
import Cookies from 'js-cookie'
import { decodeJwt } from 'jose'
import { ApiAvatar, type ApiAvatarMessage } from '../../common/messages/api-avatars'
import type { AvatarRef } from '../../common/messages/avatar-ref'
import Snackbar from './components/snackbar'

const jsonHeaders = {
  Accept: 'application/json, text/plain, */*',
  'Content-Type': 'application/json',
}

export interface Message {
  type: 'visit' | 'chat' | 'join' | 'leave' | 'navigate' | 'teleport' | 'reconnect'
  sender?: string
  createdAt?: Date
  data?: string
}

const VOXELS_TEAM = ['0x2D891ED45C4C3EAB978513DF4B92a35Cf131d2e2', '0x86b6Dcc9eb556e55485d627e5D4393b616A8Afb8', '0xa13b052759aC009D4b7643f61E77FeC54492f446', '0x0fA074262d6AF761FB57751d610dc92Bac82AEf9'].map((w) => w.toLowerCase())

const MESSAGE_CHANNEL = 'channel'

type NamesObject = {
  names: string[]
  name: string
}

export enum AppEvent {
  Load = 'load',
  Login = 'login',
  Logout = 'logout',
  AvatarLoad = 'avatar-load', // event for when we got all the user info from the db
  ErrorLogin = 'error-login',
  Change = 'change',
  ProviderMessage = 'provider-message',
  CanvasEngaged = 'canvas-engaged',
  Exploring = 'exploring',
}

export interface StateObject {
  loading?: boolean
  wallet: string | null
  /** Identity that signed in, set only while acting as a linked wallet or email account. */
  account?: string | null
  device?: string
  moderator?: boolean
  name?: string
  unverifiedWallet?: string
  key?: string
  costume?: any
  settings?: any
  hideInstructions?: boolean
}

export interface RequestArguments {
  method: string
  params?: unknown[] | object
}

class State extends EventEmitter {
  state: StateObject
  stateLoadedCallbacks: Array<(state: StateObject) => void> = []
  avatarRef: AvatarRef = 'anon'

  constructor() {
    super()

    this.state = {
      wallet: null,
      key: null!,
      costume: {},
      settings: {},
    }
  }

  setState(args: Partial<StateObject>) {
    Object.assign(this.state, args)
    this.emit(AppEvent.Change)

    if (args.loading === false) {
      while (this.stateLoadedCallbacks.length) {
        const callback = this.stateLoadedCallbacks.shift()
        if (!callback) continue
        callback(this.state)
      }
    }
  }
}

export class Appstate extends State {
  rememberSignIn = false
  showSnackbar = Snackbar.show ?? console.log
  // the world the "Play" button enters: set by the parcel/womp page you're viewing
  visitUrl = signal<string | undefined>(undefined)
  private lastOnlineIntervalHandle: NodeJS.Timeout | null = null
  private session = 0

  constructor() {
    super()

    try {
      if (typeof window === 'undefined') {
        return
      }
      if (typeof localStorage === 'undefined') {
        return
      }
    } catch (e) {
      // sandboxed iframe
      console.log('sandboxed iframe')
    }

    this.on(AppEvent.AvatarLoad, () => {
      this.subscribeLastOnline()
    })
    this._initiate()

    window.addEventListener('storage', this.onStorage)
  }

  isAdmin() {
    return VOXELS_TEAM.includes(this.state.wallet?.toLowerCase() ?? '')
  }

  get hasMetamask(): boolean {
    return !!window.ethereum && window.ethereum?.isMetaMask
  }

  get hasWeb3Extension() {
    return !!window.ethereum && !this.hasMetamask
  }

  get signedIn() {
    return !!this.state.wallet
  }

  get isMobile() {
    return typeof navigator !== 'undefined' && navigator.userAgent.match(/mobile/i)
  }

  get wallet() {
    return this.state.wallet
  }

  isOwner(ref: AvatarRef | null | undefined): boolean {
    if (!this.state.wallet || !ref) return false
    const w = typeof ref === 'object' ? ref.owner : ref
    return w.toLowerCase() === this.state.wallet.toLowerCase()
  }

  onStorage = (e: StorageEvent) => {
    if (e.key == MESSAGE_CHANNEL && e.newValue) {
      const msg = JSON.parse(e.newValue) as Message
      if (msg.type == 'teleport' && msg.data?.match('/play')) {
        const coords = msg.data.slice(5)
        window.persona.teleport(coords)
      }
      if (msg.type == 'reconnect') {
        this.loadAvatar()
        ;(window as any).connector?.reconnect()
      }
    }
  }

  send(message: Message) {
    const nonce = Math.random()
    this.localStorage?.setItem(MESSAGE_CHANNEL, JSON.stringify({ ...message, nonce }))
  }

  get localStorage(): Storage | undefined {
    try {
      return localStorage
    } catch (e) {
      // sandboxed iframe
      console.log('sandboxed iframe')
      return
    }
  }

  async setKey(key: string) {
    const session = ++this.session
    this.setState({ loading: true })
    try {
      const ping = await fetch('/api/ping', { signal: AbortSignal.timeout(15000) })
      const result = ping.ok ? await ping.json() : null
      // A different tab may have replaced the cookie while the request was in flight.
      if (session !== this.session || Cookies.get('jwt') !== key) return
      if (ping.status === 401 || ping.status === 403 || result?.success === false) return this.signout()
      if (result?.success !== true) return

      const payload = decodeJwt(key) as any
      this.setState({ key, wallet: payload.wallet.toLowerCase(), account: payload.account?.toLowerCase() ?? null, device: payload.device })
      this.emit(AppEvent.Login, false, true)
      await this.loadAvatar()
    } catch {
      console.debug('Could not restore the session. Reload to retry.')
    } finally {
      if (session === this.session && this.state.loading) this.setState({ loading: false })
    }
  }

  setName(name: string | undefined) {
    this.setState({ name })
  }

  signout() {
    this.session++
    const { device, key } = this.state
    if (device && key) {
      void fetch('/api/devices/' + device, { method: 'DELETE', credentials: 'omit', headers: { Authorization: 'Bearer ' + key }, keepalive: true }).catch(() => {})
    }
    try {
      this.localStorage?.removeItem('cv-wearables-owned')
    } catch {}
    try {
      sessionStorage.removeItem('showbox_guest_pass')
    } catch {}

    Cookies.remove('jwt')
    this.avatarRef = 'anon'

    this.setState({
      loading: false,
      wallet: null!,
      account: null,
      device: undefined,
      key: null!,
      moderator: false,
      name: null!,
      costume: {},
    })

    this.unsubscribeLastOnline()
    this.emit(AppEvent.Logout)
  }

  async fetchNames(): Promise<NamesObject> {
    const f = await fetch(`/api/avatar/${this.state.wallet}/names`)
    if (!f.ok) throw new Error('Could not fetch names')

    return await f.json()
  }

  subscribeLastOnline() {
    this.updateLastOnline()
    if (this.lastOnlineIntervalHandle) clearInterval(this.lastOnlineIntervalHandle)
    this.lastOnlineIntervalHandle = setInterval(this.updateLastOnline.bind(this), 30e3)
  }

  unsubscribeLastOnline() {
    if (this.lastOnlineIntervalHandle) clearInterval(this.lastOnlineIntervalHandle)
  }

  updateLastOnline() {
    if (!this.state?.wallet) {
      console.log('no wallet in updateLastOnline')
      return
    }
    const key = this.state.key
    fetch(`/api/avatar/${this.state?.wallet}/online`, { method: 'POST', credentials: 'include' })
      .then((res) => {
        if (res.status === 401 && this.state.device && key === this.state.key && key === Cookies.get('jwt')) this.signout()
      })
      .catch(console.error)
  }

  async onLoad() {
    this.loadAvatar()
  }

  async loadAvatar(nonce?: boolean) {
    if (!this.signedIn || !this.state.wallet) {
      console.error('Can not load avatar if not logged in')
      return
    }
    const session = this.session
    this.setState({ loading: true })
    let url = `/api/avatars/${this.state.wallet.toLowerCase()}.json`
    if (nonce) {
      url += '?nonce=' + Math.random() * 1000
    }

    let data: ApiAvatarMessage
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
      if (!res.ok) throw res
      data = (await res.json()) ?? {}
    } catch {
      if (session === this.session) this.setState({ loading: false })
      return
    }
    if (session !== this.session) return

    const name = data.avatar?.name ?? undefined // || (data.avatar?.owner && data.avatar?.owner?.slice(0, 10) + '...') || 'anonymous'
    const moderator = (data.avatar && data.avatar.moderator) || false
    const costume = (data.avatar && data.avatar.costume) || {}
    const settings = (data.avatar && data.avatar.settings) || {}

    if (data.avatar?.id) {
      this.avatarRef = { id: data.avatar.id, name: data.avatar.name!, owner: data.avatar.owner, created_at: data.avatar.created_at! }
    }

    this.setState({ name, moderator, costume, settings, loading: false })
    this.emit(AppEvent.AvatarLoad)
  }

  async setAvatar(changes: Partial<ApiAvatar>) {
    const result = await fetch(process.env.API + `/avatar`, {
      method: 'post',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(changes),
    })

    await result.json()
    app.loadAvatar(true)

    console.log('Settings saved.')
  }

  /**
   * Await the state to ensure it is loaded before using
   */
  getState(): Promise<StateObject> {
    return new Promise((resolve) => {
      if (this.state.loading) {
        this.stateLoadedCallbacks.push(resolve)
      } else {
        resolve(this.state)
      }
    })
  }

  onToken(key: string, name: string | null, isNewUser: boolean): void {
    const payload = decodeJwt(key) as any
    if (!payload || typeof payload !== 'object') {
      console.error('Invalid JWT')
      return
    }
    const wallet = payload.wallet.toLowerCase()
    this.session++
    this.setState({ key, name: name ?? undefined, wallet, account: payload.account?.toLowerCase() ?? null, device: payload.device })
    this.loadAvatar()
    this.emit(AppEvent.Login, isNewUser)
  }

  async emailSignin(email: string, code: string): Promise<{ token: string; name: string | null; isNewUser: boolean } | null> {
    let f
    try {
      f = await fetch(`${process.env.API}/signin`, {
        method: 'POST',
        credentials: 'include',
        headers: jsonHeaders,
        body: JSON.stringify({ email, code }),
      })
    } catch {
      this.emit(AppEvent.ErrorLogin)
      console.error('Network Error, please try again a few minutes')
      return null
    }
    const r = (await f.json()) as { success: boolean; name: string | null; token: string; isNewUser: boolean }
    if (!r.success) {
      this.emit(AppEvent.ErrorLogin)
      return null
    }
    return { token: r.token, name: r.name, isNewUser: r.isNewUser }
  }

  private async _initiate() {
    if (!document['addEventListener']) {
      return
    }

    try {
      var jwtKey = Cookies.get('jwt')
    } catch (e) {
      console.log('sandboxed iframe, no jwt')
    }

    if (jwtKey) {
      await this.setKey(jwtKey)
    } else {
      // clean name if we dont have a JWT
      this.setState({ name: undefined })
    }
  }
}

export const app = new Appstate()

// which sidebar folders are open, persisted like the other local settings
export const navOpen = signal<Record<string, boolean>>({ Exploring: true })
try {
  const v = localStorage.getItem('navOpen')
  if (v) navOpen.value = JSON.parse(v)
} catch {}

export function toggleFolder(name: string, open: boolean) {
  if (!!navOpen.value[name] === open) return
  navOpen.value = { ...navOpen.value, [name]: open }
  try {
    localStorage.setItem('navOpen', JSON.stringify(navOpen.value))
  } catch {}
}

// For debugging
if (typeof window !== 'undefined') {
  window.app = app
}

// right-click an nft in-world to heart it. eip -> where it hangs. persisted like a shopping cart
export type LikedArt = { parcel: number; location: string }
export const likedArt = signal<Record<string, LikedArt>>({})
try {
  const v = localStorage.getItem('liked-art')
  if (v) likedArt.value = JSON.parse(v)
} catch {}

export function toggleLike(eip: string, art: LikedArt) {
  const next = { ...likedArt.value }
  if (next[eip]) delete next[eip]
  else next[eip] = art
  likedArt.value = next
  try {
    localStorage.setItem('liked-art', JSON.stringify(next))
  } catch {}
}
