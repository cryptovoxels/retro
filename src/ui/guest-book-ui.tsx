import { isAddress } from 'ethers'
import { Component, Fragment, render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { getAvatarNameFromWallet } from '../../common/helpers/apis'
import { pluralize } from '../../common/helpers/english-helper'
import { openDialog } from '../../common/helpers/ui-helpers'
import { copyTextToClipboard, shorterWallet } from '../../common/helpers/utils'
import { PanelType } from '../../web/src/components/panel'
import cachedFetch, { invalidateUrl } from '../../web/src/helpers/cached-fetch'
import { giftChains, giftWearable } from '../../web/src/helpers/gift-wearable'
import { app, AppEvent } from '../../web/src/state'
import type GuestBook from '../features/guest-book'

interface Props {
  onClose?: (e: MouseEvent) => void
  guestBook: GuestBook
}

interface State {
  signing: boolean
  signedIn?: boolean
  wallets: string[]
}

export class GuestBookUi extends Component<Props, State> {
  static currentElement: Element
  static lastGuestBookId: string
  static namesByWallet: Record<string, string> = {}

  constructor(props: Props) {
    super()

    this.state = {
      signing: false,
      wallets: props.guestBook.getVerifiedWallets(),
    }
  }

  get guestBookFeature() {
    return this.props.guestBook as GuestBook
  }

  get parcelName() {
    return this.props.guestBook.parcel.name || this.props.guestBook.parcel.address
  }

  get hasUserSigned() {
    if (!app.signedIn || !app.state.wallet) {
      return false
    }
    return !!this.wallets.find((w) => app.state.wallet && w.toLowerCase() === app.state.wallet.toLowerCase())
  }

  get wallets() {
    return this.state.wallets
  }

  get walletsCount() {
    return this.wallets?.length || 0
  }

  componentDidMount() {
    app.on(AppEvent.Change, this.onAppChange)
    if (GuestBookUi.lastGuestBookId !== this.props.guestBook.uuid) {
      // Guestbook has changed (we clicked on another one) nerf saved names
      GuestBookUi.namesByWallet = {}
      GuestBookUi.lastGuestBookId = this.props.guestBook.uuid
    }

    /**
     * GuestBookUi.namesByWallet is set by Signer on name fetch.
     * This is to avoid spamming of name queries on re-open
     */
  }

  onAppChange = () => {
    const { signedIn } = app

    this.setState({ signedIn })
  }

  componentWillUnmount() {
    app.removeListener('change', this.onAppChange)
  }

  async signGuestBook() {
    if (!app.signedIn) {
      return
    }

    if (!this.guestBookFeature) {
      return
    }

    if (this.guestBookFeature?.hasUserSigned) {
      return
    }
    if (this.state.signing) {
      return
    }
    this.setState({ signing: true })

    try {
      const success = await this.guestBookFeature.signGuestBook()

      if (success) {
        app.showSnackbar(`You have signed this parcel's Guestbook`, PanelType.Success)
      }
    } catch (e: any) {
      console.error(e)
      app.showSnackbar(`Error signing guestbook: ${e?.message}`, PanelType.Warning)
    } finally {
      this.setState({
        signing: false,
        wallets: this.guestBookFeature.getVerifiedWallets(),
      })
    }
  }

  cleanBook = () => {
    if (!confirm('Are you sure you want to reset your guest book?')) {
      return
    }
    this.guestBookFeature.clearSignatures()
    this.setState({ wallets: this.guestBookFeature.getVerifiedWallets() })
  }

  render() {
    return (
      <div style="display: flex; flex-direction: column; gap: 1rem">
        <header>
          <h3 style="margin: 0; padding-right: 1rem">Guest book</h3>
          <button className="close" aria-label="Close" onClick={this.props.onClose}>
            &times;
          </button>
          <div style="overflow-wrap: anywhere">
            {this.parcelName} &middot; {this.walletsCount} {pluralize(this.walletsCount, 'signature')}
          </div>
        </header>
        {!app.signedIn ? (
          <span>Sign in to add your name</span>
        ) : (
          !this.hasUserSigned && <input type="button" disabled={this.state.signing} value={this.state.signing ? 'Signing...' : 'Sign guest book'} onClick={() => this.signGuestBook()} />
        )}
        {!!this.walletsCount && <Signers key={app.state.wallet || ''} wallets={this.wallets} book={this.guestBookFeature} cleanBook={this.cleanBook} />}
      </div>
    )
  }
}

export function toggleGuestBookUi(guestBook: GuestBook) {
  if (GuestBookUi.currentElement?.isConnected) {
    render(null, GuestBookUi.currentElement)
    GuestBookUi.currentElement.remove()
    GuestBookUi.currentElement = null!
    if (!document.querySelector('.pointer-lock-close,.overlay')) {
      ;(window as any).engine?.setBlur?.(false)
    }
  } else {
    const { el, close } = openDialog('pointer-lock-close')
    el.style.cssText = 'width: 30rem; min-width: 0; max-width: calc(100vw - 4rem)'
    GuestBookUi.currentElement = el

    const onClose = () => {
      GuestBookUi.currentElement = null!
      close()
    }

    render(<GuestBookUi onClose={onClose} guestBook={guestBook} />, el)
  }
}

function Signers({ wallets, book, cleanBook }: { wallets: string[]; book: GuestBook; cleanBook: () => void }) {
  const owner = app.state.wallet?.toLowerCase()
  const canGift = book.parcel.canEdit && owner && isAddress(owner)
  const [recipient, pick] = useState('')
  const [items, setItems] = useState<any[]>([])
  const [notice, setNotice] = useState('')
  const [id, select] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<Record<string, string>>({})
  const item = items.find((w) => w.id === id)

  async function choose(wallet: string) {
    select('')
    if (recipient === wallet) return pick('')
    pick(wallet)
    if (items.length || busy) return
    setBusy(true)
    setNotice('Loading wearables...')
    try {
      const res = await cachedFetch(`/api/avatars/${owner}/assets`, undefined, 5)
      const { assets, ownership_incomplete } = await res.json()
      const owned = assets.filter((w: any) => w.is_owned && w.quantity > 0 && giftChains[w.chain_id] && w.token_id != null && isAddress(w.collection_address))
      setItems(owned)
      setNotice(ownership_incomplete ? 'Some wearables could not be loaded.' : owned.length ? '' : 'No wearables to gift.')
    } catch {
      setNotice('Could not load your wearables.')
    } finally {
      setBusy(false)
    }
  }

  async function gift() {
    const to = recipient.toLowerCase()
    if (!canGift || busy || !item?.quantity || to === owner || sent[to]) return
    if (!book.verifySignature(recipient, book.signatures[recipient])) return app.showSnackbar('This signature is no longer valid.', PanelType.Warning)
    const network = giftChains[item.chain_id]
    if (!confirm(`Send one ${item.name || 'wearable'} (#${item.token_id}) on ${network}?\n\nTo ${to}\n\nThis transfers your copy and costs gas.`)) return
    setBusy(true)
    try {
      const quantity = await giftWearable(item, to)
      setItems(items.map((w) => (w === item ? { ...w, quantity } : w)))
      setSent({ ...sent, [to]: item.name || 'Wearable' })
      pick('')
      invalidateUrl(`/api/avatars/${owner}/assets*`)
      invalidateUrl(`/api/avatars/${to}/assets*`)
      app.showSnackbar('Gift sent.', PanelType.Success)
    } catch (e: any) {
      if (e?.code !== 'ACTION_REJECTED') app.showSnackbar(e?.shortMessage || e?.message || 'Could not send gift.', PanelType.Warning)
    } finally {
      setBusy(false)
    }
  }

  const copyWallets = () => {
    copyTextToClipboard(
      wallets.join(','),
      () => app.showSnackbar('Wallets copied.'),
      () => app.showSnackbar('Could not copy wallets.'),
    )
  }

  return (
    <>
      <div style="max-height: max(14rem, 40vh); overflow: auto">
        <table>
          <thead>
            <tr>
              <th>name</th>
              <th>wallet</th>
              {canGift && <th aria-label="Gift" style="width: 4rem" />}
            </tr>
          </thead>
          <tbody>
            {wallets.map((wallet) => {
              const to = wallet.toLowerCase()
              return (
                <Fragment key={wallet}>
                  <tr>
                    <td style="overflow-wrap: anywhere; padding-right: 1rem">
                      <Signer wallet={wallet} />
                      {to === owner && ' (you)'}
                    </td>
                    <td title={wallet} style="white-space: nowrap; padding-right: 1rem">
                      {shorterWallet(wallet, 14)}
                    </td>
                    {canGift && (
                      <td style="text-align: right">
                        {to !== owner && (sent[to] ? <span title={sent[to]}>Sent</span> : <input type="button" value={recipient === wallet ? 'Cancel' : 'Gift'} disabled={busy} onClick={() => choose(wallet)} />)}
                      </td>
                    )}
                  </tr>
                  {canGift && recipient === wallet && (
                    <tr>
                      <td colSpan={3} ref={(el) => el?.scrollIntoView?.({ block: 'nearest' })}>
                        {notice && <div>{notice}</div>}
                        {!!items.length && (
                          <div class="f">
                            <select aria-label="Wearable to gift" style="width: 0; min-width: 100%" value={id} disabled={busy} onChange={(e) => select(e.currentTarget.value)}>
                              <option value="">Choose a wearable</option>
                              {items.map((w) => (
                                <option key={w.id} value={w.id} disabled={!w.quantity}>
                                  {w.name || 'Wearable'} #{w.token_id} - {w.collection_name} ({giftChains[w.chain_id]})
                                </option>
                              ))}
                            </select>
                            {item && (
                              <div style="display: flex; justify-content: space-between; align-items: center">
                                <span>
                                  {item.quantity} left on {giftChains[item.chain_id]}
                                </span>
                                <input type="button" value={busy ? 'Sending...' : 'Send one'} disabled={busy || !item.quantity} onClick={gift} />
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <div style="display: flex; justify-content: space-between; align-items: start">
        <input type="button" value="Copy all wallets" onClick={copyWallets} />
        {book.parcel.canEdit && (
          <details>
            <summary>manage book</summary>
            <input type="button" disabled={busy} value="Reset book" onClick={cleanBook} />
          </details>
        )}
      </div>
    </>
  )
}

function Signer({ wallet }: { wallet: string }) {
  const [name, setName] = useState(GuestBookUi.namesByWallet[wallet])

  useEffect(() => {
    if (!name)
      getAvatarNameFromWallet(wallet, true).then((value) => {
        GuestBookUi.namesByWallet[wallet] = value
        setName(value)
      })
  }, [wallet])

  return <>{name || 'Unnamed'}</>
}
