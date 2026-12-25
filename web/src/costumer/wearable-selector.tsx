import { Component } from 'preact'
import { debounce } from 'lodash'
import cachedFetch from '../helpers/cached-fetch'
import { app } from '../state'
import { Attachment } from './index'
import WearableIcon from '../components/wearable-icon'

type WearableRow = { id: string; name: string; is_free: boolean }
type Mode = 'owned' | 'free'

interface Props {
  attachment: Attachment
  bone: string
  onPick: (w: WearableRow) => void
}

interface State {
  query: string
  open: boolean
  owned: WearableRow[] | null
  incomplete: boolean
  free: WearableRow[] | null
  freeSearch: WearableRow[] | null
  mode: Mode
}

export default class WearableSelector extends Component<Props, State> {
  private wallet = app.state.wallet

  state: State = {
    query: '',
    open: true,
    owned: null,
    incomplete: false,
    free: null,
    freeSearch: null,
    mode: 'owned',
  }

  componentDidMount() {
    void this.loadOwned()
  }

  componentDidUpdate(prev: Props) {
    if (this.wallet !== app.state.wallet) {
      this.wallet = app.state.wallet
      void this.loadOwned()
    }
    if (prev.bone !== this.props.bone) {
      this.setState({ query: '', free: null, freeSearch: null })
      if (this.state.mode === 'free') void this.loadFree()
    }
  }

  loadOwned = async () => {
    const wallet = this.wallet
    this.setState({ owned: null, incomplete: false, query: '', mode: 'owned' })
    if (!wallet) return this.setMode('free')
    let owned: WearableRow[] = []
    let incomplete = false
    try {
      const res = await cachedFetch(`/api/avatars/${wallet.toLowerCase()}/assets`, undefined, 5)
      const data = await res.json()
      owned = data.assets.filter((w: any) => w.is_owned === true && w.quantity > 0)
      incomplete = !!data.ownership_incomplete
    } catch {
      incomplete = true
    }
    if (wallet !== this.wallet) return
    this.setState({ owned, incomplete })
    if (!owned.length && this.state.mode === 'owned') this.setMode('free')
  }

  loadFree = async (query = '') => {
    const { bone } = this.props
    const path = query ? `search?q=${encodeURIComponent(query)}` : `suggest?bone=${encodeURIComponent(bone)}`
    let items: WearableRow[] = []
    try {
      const res = await cachedFetch(`/api/wearables/${path}`)
      const { wearables } = await res.json()
      items = wearables.filter((w: WearableRow) => w.is_free)
    } catch {
      // Leave the other tab usable if the free catalog is unavailable.
    }
    if (bone !== this.props.bone) return
    if (!query) this.setState({ free: items })
    else if (this.state.query.trim() === query) this.setState({ freeSearch: items })
  }

  setMode = (mode: Mode) => {
    this.setState({ mode, query: '', freeSearch: null })
    if (mode === 'free' && !this.state.free) void this.loadFree()
  }

  searchFree = debounce(this.loadFree, 300)

  onInput = (e: Event) => {
    const query = (e.currentTarget as HTMLInputElement).value
    this.setState({ query, freeSearch: null })
    if (this.state.mode === 'free' && query.trim()) this.searchFree(query.trim())
  }

  render() {
    const { attachment } = this.props
    const { query, open, owned, free, freeSearch, mode, incomplete } = this.state
    const q = query.trim().toLowerCase()

    const showingOwned = mode === 'owned'
    const items = showingOwned ? (q ? owned?.filter((w) => w.name?.toLowerCase().includes(q)) : owned) : q ? freeSearch : free

    const grid = (list: WearableRow[]) =>
      list.map((w) => (
        <li key={w.id} class={attachment.wid === w.id ? 'active' : ''} onClick={() => this.props.onPick(w)}>
          <WearableIcon id={w.id} title={w.name} />
          <span>{w.name}</span>
        </li>
      ))

    return (
      <div class="wearable-selector">
        <div class="f">
          {this.wallet && (
            <button type="button" aria-pressed={mode === 'owned'} onClick={() => this.setMode('owned')}>
              owned
            </button>
          )}
          <button type="button" aria-pressed={mode === 'free'} onClick={() => this.setMode('free')}>
            free
          </button>
        </div>
        <div class="f">
          <input type="search" value={query} placeholder="search wearables..." onInput={this.onInput} />
          <button type="button" aria-expanded={open} onClick={() => this.setState({ open: !open })}>
            {open ? 'Hide' : 'Show'}
          </button>
        </div>
        {open && (
          <div class="wearable-selector-grid">
            {!items && <span>loading...</span>}
            {showingOwned && incomplete && <span>Could not load all owned wearables.</span>}
            {items && items.length > 0 && (
              <>
                <h4>{mode === 'owned' ? 'owned' : 'free'}</h4>
                <ul>{grid(items)}</ul>
              </>
            )}
            {items?.length === 0 && !(showingOwned && incomplete) && <span>{showingOwned && !q ? 'no owned wearables' : 'no results'}</span>}
          </div>
        )}
      </div>
    )
  }
}
