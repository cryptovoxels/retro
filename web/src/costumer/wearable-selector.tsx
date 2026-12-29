import { Component } from 'preact'
import { debounce } from 'lodash'
import cachedFetch from '../helpers/cached-fetch'
import { app } from '../state'
import { Attachment } from './index'
import WearableIcon from '../components/wearable-icon'
import { CostumeAttachment, Fit, wearableFit } from '../../../common/messages/costumes'

type WearableRow = { id: string; name: string; is_free: boolean; default_bone?: string; default_settings?: Fit }
type Mode = 'owned' | 'free' | 'drafts'

interface Props {
  attachment: Attachment
  bone: string
  onPick: (a: CostumeAttachment) => void
}

interface State {
  query: string
  open: boolean
  owned: WearableRow[] | null
  drafts: WearableRow[]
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
    drafts: [],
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
      this.setState({ free: null, freeSearch: null })
      if (this.state.mode === 'free') void this.loadFree(this.state.query.trim())
    }
  }

  loadOwned = async () => {
    const wallet = this.wallet
    this.setState({ owned: null, drafts: [], incomplete: false, query: '', mode: 'owned' })
    if (!wallet) return this.setMode('free')
    let owned: WearableRow[] = []
    let drafts: WearableRow[] = []
    let incomplete = false
    try {
      const res = await cachedFetch(`/api/avatars/${wallet.toLowerCase()}/assets`, undefined, 5)
      const data = await res.json()
      owned = data.assets.filter((w: any) => w.is_owned === true && w.quantity > 0)
      drafts = data.assets.filter((w: any) => w.token_id === null && w.author?.toLowerCase() === wallet.toLowerCase())
      incomplete = !!data.ownership_incomplete
    } catch {
      incomplete = true
    }
    if (wallet !== this.wallet) return
    this.setState({ owned, drafts, incomplete })
    if (!owned.length && this.state.mode === 'owned') this.setMode(drafts.length ? 'drafts' : 'free')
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
    const mine = showingOwned ? owned : this.state.drafts
    const items = mode === 'free' ? (q ? freeSearch : free) : q ? mine?.filter((w) => w.name?.toLowerCase().includes(q)) : mine

    const pick = (w: WearableRow) => {
      const fit = !attachment.wid && w.default_bone === attachment.bone ? wearableFit(w.default_settings) : undefined
      this.props.onPick({ ...attachment, ...fit, wid: w.id, wearable: { id: w.id, name: w.name } })
    }
    const grid = (list: WearableRow[]) =>
      list.map((w) => (
        <li key={w.id} class={attachment.wid === w.id ? 'active' : ''} title={w.name} onClick={() => pick(w)}>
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
          {!!this.state.drafts.length && (
            <button type="button" aria-pressed={mode === 'drafts'} onClick={() => this.setMode('drafts')}>
              drafts
            </button>
          )}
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
                <h4>{mode}</h4>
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
