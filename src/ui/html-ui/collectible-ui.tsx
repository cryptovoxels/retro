import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import cachedFetch from '../../../web/src/helpers/cached-fetch'
import { costumeLimit, type Costume } from '../../../common/messages/costumes'
import { getWearableGif } from '../../../web/src/helpers/wearable-helpers'

import CollectibleModel from '../../features/collectible-model'
import { openDialog } from '../../../common/helpers/ui-helpers'
import { HTMLUi } from './html-ui'
import { NftMediaBox, mediaAspect } from './nft-view'
import { SUPPORTED_CHAINS_BY_ID } from '../../../common/helpers/chain-helpers'
import { avatarName } from '../../../common/messages/avatar-ref'

type Props = {
  collectible: CollectibleModel
  onClose: () => void
  status?: string
  scene: BABYLON.Scene
  dialogEl: HTMLElement
}
type State = {
  collectible: CollectibleModel
  status?: string
}

function collectibleUrl(item: any) {
  return `${process.env.ASSET_PATH}/collections/${SUPPORTED_CHAINS_BY_ID[item.chain_id]}/${item.collection_address}/${item.token_id}`
}

function TryLook({ feature, close }: { feature: CollectibleModel; close: () => void }) {
  const [rows, set] = useState<{ hash: string; name: string }[]>([])
  const wid = feature.collectibleWid
  useEffect(() => {
    if (!wid) return
    let active = true
    cachedFetch('/api/looks?wid=' + encodeURIComponent(wid))
      .then((r) => r.json())
      .then((d) => {
        if (active) set(d.looks || [])
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [wid])
  return (
    <>
      {rows.map((row) => (
        <div key={row.hash}>
          <button
            onClick={() => {
              close()
              void previewLook(feature, row.hash)
            }}
          >
            Try full look - {row.name}
          </button>{' '}
          <a href={'/shop/looks/' + row.hash} onClick={close}>
            View set
          </a>
        </div>
      ))}
    </>
  )
}

export async function previewLook(feature: CollectibleModel, hash: string) {
  const connector = window.connector
  const avatar = connector?.persona?.avatar
  const manager = avatar?.attachmentManager
  if (!connector || !avatar || !manager) return
  const url = '/shop/looks/' + hash
  const panel = document.createElement('dialog')
  panel.className = 'pointer-lock-close'
  panel.style.cssText = 'position:fixed;top:auto;bottom:1rem;max-width:95vw'
  const parent = document.querySelector('.client') || document.body
  parent.appendChild(panel)
  // The preview keeps an overlay open, so the collectible dialog leaves the world blurred.
  ;(window as any).engine?.setBlur?.(false)
  const original = manager.costume
  const attached = manager.attachments.slice()
  const vrm = avatar.src
  const first = connector.controls.enterThirdPerson()
  const parcel = connector.enteredParcel
  const scene = window.scene
  const check = scene?.onBeforeRenderObservable.add(() => {
    if (connector.enteredParcel !== parcel || !panel.isConnected || avatar !== connector.persona?.avatar) done()
  })
  function done() {
    check?.remove()
    scene?.onDisposeObservable.removeCallback(done)
    window.removeEventListener('dialogopen', done)
    panel.onclose = null
    panel.close()
    render(null, panel)
    panel.remove()
    if (preview && avatar?.attachmentManager?.costume === preview) {
      avatar.attachmentManager.generateCostume(original ?? undefined, true)
      for (const temp of attached.slice(original?.attachments?.length ?? 0)) avatar.attachmentManager.wear(temp)
    }
    if (vrm) avatar?.clearPreview()
    if (first) connector?.controls.enterFirstPerson()
  }
  let preview: Costume | undefined
  scene?.onDisposeObservable.addOnce(done)
  panel.onclose = done
  window.addEventListener('dialogopen', done)
  panel.showModal()
  render(<button onClick={done}>Loading look... Cancel</button>, panel)
  try {
    const data = await (await cachedFetch('/api/looks/' + hash)).json()
    if (!panel.isConnected) return
    if (vrm) await avatar.wearPreview(null)
    if (!panel.isConnected) return
    const costume: Costume = data.listing.costume
    const item = costume.attachments?.filter((p) => p.wid === feature.collectibleWid) ?? []
    function change(full: boolean) {
      const rest = (original?.attachments || []).filter((p) => !item.some((i) => i.bone === p.bone)).slice(0, costumeLimit - item.length)
      preview = full ? costume : { ...costume, skin: original?.skin || '', attachments: [...rest, ...item] }
      avatar?.attachmentManager?.generateCostume(preview, true)
      render(
        <>
          <strong>{costume.name}</strong> <button onClick={() => change(!full)}>{full ? 'Just this item' : 'Full look'}</button>{' '}
          <a href={url} onClick={done}>
            View set
          </a>{' '}
          <button onClick={done}>Done</button>
        </>,
        panel,
      )
    }
    change(true)
  } catch {
    if (panel.isConnected)
      render(
        <>
          <a href={url}>Open in shop</a> <button onClick={done}>Done</button>
        </>,
        panel,
      )
  }
}

export class CollectibleHTMLUi extends HTMLUi<Props, State> {
  static currentElement: HTMLElement

  constructor(props: Props) {
    super()

    this.state = {
      collectible: props.collectible,
    }
  }

  get asset() {
    return this.feature?.description.collectible
  }

  get enteredParcel() {
    return this.connector.enteredParcel
  }

  get name() {
    return this.asset?.name
  }

  get collection_name() {
    return this.asset?.collection_name
  }

  get urlPage() {
    if (this.asset) return collectibleUrl(this.asset)
  }

  get collection_address() {
    return this.asset?.collection_address
  }

  get isTriable() {
    return !!this.feature?.description.tryable
  }

  get openseaUrl() {
    return this.asset?.chain_id == 1 ? 'https://opensea.io/assets/ethereum/' : 'https://opensea.io/assets/matic/'
  }

  get connector() {
    return window.connector
  }

  get isWearing() {
    return this.feature && this.feature.currentAvatar === this.connector.persona.avatar
  }

  get feature() {
    return this.state.collectible
  }

  componentDidMount() {}

  redirectToPage() {
    window.open(`${this.urlPage}`, '_blank')
  }

  redirectToOpensea() {
    if (this.asset) {
      window.open(`${this.openseaUrl + this.asset.collection_address}/${this.asset.token_id}`, '_blank')
    }
  }

  getAvatar(wallet: string) {
    if (!this.connector) {
      return null
    }
    return this.connector.findAvatarByWallet(wallet)
  }

  onTryCollectible() {
    this.feature?.tryOnCollectible && this.feature?.tryOnCollectible()
    this.close()
  }

  onTakeOffCollectible() {
    this.feature?.takeOffCollectible && this.feature?.takeOffCollectible()
    this.close()
  }

  close() {
    this.props.onClose()
  }

  get aspect() {
    const sx = this.feature?.scale?.x || 1
    const sy = this.feature?.scale?.y || 1
    return sx / sy || 1
  }

  render() {
    return (
      <>
        <button class="close" onClick={() => this.close()}>
          &times;
        </button>
        <h3>{this.name}</h3>
        <section className="SplitPanel">
          <div className="Panel">
            <div className="Center">
              <NftMediaBox dialogEl={this.props.dialogEl} aspect={this.aspect} onDismiss={() => this.close()}>
                {(setAr) => (
                  <>
                    <img src={getWearableGif(this.asset)} onLoad={mediaAspect(setAr)} />
                    {this.isTriable && (
                      <div className="overlay-large-button" onClick={() => (this.isWearing ? this.onTakeOffCollectible() : this.enteredParcel && this.onTryCollectible())}>
                        <h1>{this.isWearing ? 'Remove' : 'Try it on'}</h1>
                        <small>
                          {!!this.isWearing
                            ? `You're currently testing this wearable. Click to remove it`
                            : this.enteredParcel
                              ? `Try this wearable with the author's recommended placement`
                              : `Enter this parcel to be able to tryOnCollectible this collectible.`}
                        </small>
                      </div>
                    )}
                  </>
                )}
              </NftMediaBox>
            </div>
          </div>
          <div className="Panel">
            <div className="OverlayHighlightContent">
              <h4>Collection:</h4>
              <p>{this.collection_name}</p>
            </div>
            <div className="OverlayHighlightContent -scrollable">
              <h4>Description</h4>
              <p>{this.asset?.description}</p>
            </div>
            <div className="OverlayHighlightContent -link">
              <h4>Creator</h4>
              <p>{this.asset?.author ? avatarName(this.asset.author as any) : ''}</p>
            </div>
            <div className="OverlayHighlightContent">
              <h4>Chain</h4>
              <p>{this.asset?.chain_id == 137 ? 'Matic' : 'Ethereum'}</p>
            </div>
            <div className="OverlayHighlightContent">
              <h4>Token Id</h4>
              <p>{this.asset?.token_id}</p>
            </div>
            <div className="OverlayHighlightContent">
              <button
                onClick={() => {
                  this.redirectToPage()
                }}
              >
                View Collectible
              </button>
              {this.isTriable && this.enteredParcel && this.feature && <TryLook feature={this.feature} close={() => this.close()} />}
              <button
                onClick={() => {
                  this.redirectToOpensea()
                }}
              >
                View on OpenSea
              </button>
            </div>
          </div>
        </section>
      </>
    )
  }
}

export default function showCollectibleHTMLUi(collectible: CollectibleModel, scene: BABYLON.Scene) {
  const xr = window.connector?.controls?.xr
  const item = collectible.description.collectible
  if (xr?.active && item) {
    xr.review({
      title: item.name || 'Collectible',
      subtitle: [item.collection_name, '#' + item.token_id].filter(Boolean).join(' / '),
      text: [item.author && avatarName(item.author as any), item.description].filter(Boolean).join('\n'),
      image: getWearableGif(item),
      action: { label: 'View link', run: () => window.ui?.openLink(collectibleUrl(item)) },
    })
    return
  }
  if (!!CollectibleHTMLUi.currentElement) {
    render(null, CollectibleHTMLUi.currentElement)
    CollectibleHTMLUi.currentElement = null!
    CollectibleHTMLUi.close()
  }

  // Fastview dismisses on mouse movement before shoppers can reach the try-on buttons.
  const { el, close } = openDialog('pointer-lock-close nft-view', !collectible.description.tryable)
  CollectibleHTMLUi.currentElement = el

  const onClose = () => {
    CollectibleHTMLUi.currentElement = null!
    close()
    HTMLUi.close()
  }

  render(<CollectibleHTMLUi collectible={collectible} onClose={onClose} scene={scene} dialogEl={el} />, el)
}
