import { LookLinks } from './looks'
import { Component } from 'preact'
import UploadButton from './components/upload-button'
import { app } from './state'
import { deployCollection, mintWearable, pendingTx } from './helpers/mint-collection'
import { collectionChains, maxEditions, validEditions } from '../../common/helpers/chain-helpers'
import cachedFetch, { invalidateUrl } from './helpers/cached-fetch'
import WearableIcon from './components/wearable-icon'
import { PanelType } from './components/panel'

export interface Props {
  path?: string
  id?: string
}

export interface State {
  collection?: any
  collectibles: any[]
  loading?: boolean
  more?: boolean
  page: number
  deploying?: boolean
  mintingId?: string | null
  qty: Record<string, string>
  error?: string | null
}

export default class CollectionPage extends Component<Props, State> {
  constructor(props: Props) {
    super()
    this.state = {
      collectibles: [],
      qty: {},
      page: 0,
    }
  }

  componentDidMount() {
    this.fetch()
  }

  componentDidUpdate(prev: Props) {
    if (prev.id !== this.props.id) {
      this.setState({ collection: null, collectibles: [], qty: {}, mintingId: null, deploying: false })
      void this.fetch()
    }
  }

  private request = 0

  async fetch(page = 0) {
    const request = ++this.request
    const url = `/api/collections/${this.props.id}`
    this.setState({ loading: true, error: null })
    try {
      const collection = page ? this.state.collection : (await (await cachedFetch(url, { cache: 'reload' })).json()).collection
      const path = url + '/collectibles' + (page ? `?page=${page}` : '')
      const { collectibles } = await (await cachedFetch(path, page ? undefined : { cache: 'reload' }, 5)).json()
      if (request !== this.request) return
      if (!collection || !collectibles) throw new Error()
      this.setState({ collection, page, more: collectibles.length === 256, collectibles: page ? this.state.collectibles.concat(collectibles) : collectibles, loading: false })
    } catch {
      if (request === this.request) this.setState({ loading: false, error: 'Could not load collection' })
    }
  }

  refresh = () => {
    invalidateUrl(`/api/collections/${this.props.id}*`)
    void this.fetch()
  }

  get isOwner() {
    return !!this.state.collection?.owner && this.state.collection.owner.toLowerCase() === app.wallet?.toLowerCase()
  }

  onDeploy = async () => {
    const c = this.state.collection
    if (!c?.id || !c.name || !collectionChains[c.chainid] || c.type !== 'ERC1155' || c.address || this.state.deploying || !this.isOwner) return
    this.setState({ deploying: true, error: null })
    try {
      const { address } = await deployCollection(c)
      invalidateUrl(`/api/collections/${c.id}*`)
      if (this.state.collection?.id !== c.id) return
      this.setState({ collection: { ...c, address }, deploying: false })
      app.showSnackbar?.(`deployed ${address}`, PanelType.Success)
    } catch (e: any) {
      if (this.state.collection?.id === c.id) this.setState({ deploying: false, error: e?.message || 'deploy failed' })
    }
  }

  onMint = async (w: any, qty: number) => {
    const c = this.state.collection
    if (!c?.address || !collectionChains[c.chainid] || c.type !== 'ERC1155' || !this.isOwner || !w?.id || w.token_id != null || this.state.mintingId) return
    this.setState({ mintingId: w.id, error: null })
    try {
      const { token_id: tokenId, issues } = await mintWearable(c, w.id, qty)
      invalidateUrl(`/api/collections/${c.id}*`)
      invalidateUrl(`/api/avatars/${app.wallet?.toLowerCase()}/assets*`)
      if (this.state.collection?.id !== c.id) return
      this.setState({
        mintingId: null,
        collectibles: this.state.collectibles.map((x) => (x.id === w.id ? { ...x, token_id: tokenId, issues } : x)),
      })
      app.showSnackbar?.(`minted #${tokenId}`, PanelType.Success)
    } catch (e: any) {
      if (this.state.collection?.id === c.id) this.setState({ mintingId: null, error: e?.message || 'mint failed' })
    }
  }

  mintButton(w: any, network: string) {
    const sync = pendingTx(`/api/wearables/${w.id}/minted`)
    const value = this.state.qty[w.id] ?? '1'
    const qty = /^\d+$/.test(value) ? Number(value) : 0
    const valid = validEditions(qty)
    return (
      <span>
        {!sync && (
          <label>
            Editions <input type="text" inputMode="numeric" size={10} value={value} disabled={!!this.state.mintingId} onInput={(e) => this.setState({ qty: { ...this.state.qty, [w.id]: e.currentTarget.value } })} />
          </label>
        )}{' '}
        {!sync && !valid && <small>Enter a whole number from 1 to {maxEditions.toLocaleString()}</small>}
        <button type="button" onClick={() => this.onMint(w, qty)} disabled={!!this.state.mintingId || (!sync && !valid)}>
          {this.state.mintingId === w.id ? 'Minting...' : sync ? 'Sync mint' : valid ? `Mint ${qty.toLocaleString()} on ${network}` : 'Mint'}
        </button>
      </span>
    )
  }

  render() {
    if (!this.state.collection || String(this.state.collection.id) !== this.props.id) {
      return this.state.error ? <button onClick={this.refresh}>Could not load collection. Retry</button> : <p>Loading...</p>
    }

    const c = this.state.collection
    const empty = (this.state.collectibles?.length || 0) === 0
    const network = collectionChains[c.chainid]?.name
    const supported = network && c.type === 'ERC1155'
    const upload = this.isOwner ? (
      <UploadButton
        key={c.id}
        targetCollectionId={c.id}
        onUpload={() => {
          if (this.state.collection?.id === c.id) this.refresh()
        }}
      />
    ) : null
    const deployed = !!c.address

    return (
      <section>
        <article>
          <h1>{c.name}</h1>
          {c.chainid === 137 && <LookLinks query={'collection=' + c.id} title="Looks for sale" />}
          {c.description && <p>{c.description}</p>}
          {deployed ? (
            <p>
              <small>
                {c.address} on {network || c.chainid}
              </small>
            </p>
          ) : this.isOwner && supported ? (
            <p>
              <button type="button" onClick={this.onDeploy} disabled={this.state.deploying}>
                {this.state.deploying ? 'Deploying...' : pendingTx(`/api/collections/${c.id}/deployed`) ? 'Sync deployment' : `Deploy on ${network}`}
              </button>
            </p>
          ) : (
            <p>
              <small>not deployed yet</small>
            </p>
          )}
          {this.state.error && <p>{this.state.error}</p>}

          {this.isOwner && !supported && <p>Minting requires an ERC1155 collection on Polygon or Ethereum.</p>}
          {this.isOwner && supported ? (
            <>
              <p>
                <a class="buttonish" href={`/wearables/new?collection=${c.id}`}>
                  Create wearable
                </a>
              </p>
              <details>
                <summary>bulk upload or use an existing asset</summary>
                {upload}
              </details>
            </>
          ) : (
            upload
          )}
          {empty ? (
            !upload && <p>no wearables yet</p>
          ) : (
            <table>
              <tbody>
                {this.state.collectibles.map((w) => (
                  <tr key={w.id}>
                    <td>
                      {w.token_id == null ? (
                        <a href={`/assets/${w.id}`}>
                          <WearableIcon id={w.id} title={w.name} />
                          {w.name}
                        </a>
                      ) : (
                        w.name
                      )}
                    </td>
                    <td>{w.token_id != null ? <a href={`/collections/${c.id}/collectibles/${w.token_id}`}>#{w.token_id}</a> : this.isOwner && deployed && supported ? this.mintButton(w, network) : <small>draft</small>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {this.state.more && (
            <button type="button" disabled={this.state.loading} onClick={() => this.fetch(this.state.page + 1)}>
              Load more
            </button>
          )}
        </article>

        <aside>{(app.isAdmin() || this.isOwner) && <a href={`/collections/${this.props.id}/edit`}>Edit</a>}</aside>
      </section>
    )
  }
}
