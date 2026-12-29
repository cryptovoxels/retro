import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import cachedFetch from '../../../web/src/helpers/cached-fetch'
import { costumeLimit, type Costume } from '../../../common/messages/costumes'
import { requestThumb } from '../../../web/src/helpers/voxel-thumb'
import { wearableBackground } from '../../../web/src/components/wearable-icon'
import { route } from 'preact-router'
import type CollectibleModel from '../../features/collectible-model'
import { openDialog } from '../../../common/helpers/ui-helpers'
import { HTMLUi } from './html-ui'
import { SUPPORTED_CHAINS_BY_ID } from '../../../common/helpers/chain-helpers'
import { avatarName } from '../../../common/messages/avatar-ref'

function artwork(id: string) {
  return requestThumb('/api/collectibles/' + id + '/vox', wearableBackground)
}

function WearableArt({ id, name }: { id: string; name: string }) {
  const [src, show] = useState<string>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    artwork(id).then(
      (url) => {
        if (active) show(url)
      },
      () => {
        if (active) show('')
      },
    )
    return () => {
      active = false
    }
  }, [id, attempt])
  return (
    <div style={{ display: 'grid', placeItems: 'center', aspectRatio: '1', minWidth: 0 }}>
      {src ? (
        <img style={{ display: 'block', width: '100%' }} src={src} alt={name} onError={() => show('')} />
      ) : src === '' ? (
        <button
          onClick={() => {
            show(undefined)
            retry(attempt + 1)
          }}
        >
          Retry artwork
        </button>
      ) : (
        <span role="status">Loading artwork...</span>
      )}
    </div>
  )
}

function collectibleUrl(item: any) {
  return `${process.env.ASSET_PATH}/collections/${SUPPORTED_CHAINS_BY_ID[item.chain_id]}/${item.collection_address}/${item.token_id}`
}

function TryLook({ feature, close }: { feature: CollectibleModel; close: () => void }) {
  const [rows, set] = useState<{ hash: string; name: string }[]>([])
  const [failed, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const wid = feature.collectibleWid
  useEffect(() => {
    if (!wid) return
    let active = true
    cachedFetch('/api/looks?wid=' + encodeURIComponent(wid) + '&', { cache: 'reload' })
      .then((r) => r.json())
      .then((d) => {
        if (!d.looks) throw Error()
        if (active) set(d.looks)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [wid, attempt])
  if (failed)
    return (
      <button
        onClick={() => {
          fail(false)
          retry(attempt + 1)
        }}
      >
        Retry matching looks
      </button>
    )
  return (
    <>
      {rows.map((row) => (
        <div key={row.hash} style={{ display: 'grid', gap: '0.5rem' }}>
          <strong>{row.name}</strong>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              class="primary"
              onClick={() => {
                close()
                void previewLook(feature, row.hash)
              }}
            >
              Try full look
            </button>
            <button
              onClick={() => {
                close()
                route('/shop/looks/' + row.hash)
              }}
            >
              View set
            </button>
          </div>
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
          <a href={url} onClick={done}>
            Open in shop
          </a>{' '}
          <button onClick={done}>Done</button>
        </>,
        panel,
      )
  }
}

class CollectibleHTMLUi extends HTMLUi<{ feature: CollectibleModel; close: () => void }> {
  render() {
    const { feature, close } = this.props
    const item = feature.description.collectible
    if (!item) return <></>
    const avatar = window.connector?.persona?.avatar
    const wearing = !!avatar && feature.currentAvatar === avatar
    const entered = !!window.connector?.enteredParcel
    const chain = item.chain_id == 137 ? 'Polygon' : 'Ethereum'
    return (
      <>
        <button class="close" aria-label="Close" onClick={close}>
          &times;
        </button>
        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%, 18rem), 1fr))', alignItems: 'center', gap: '1rem', overflow: 'auto', padding: '1rem' }}>
          <WearableArt id={feature.collectibleWid} name={item.name || 'Wearable'} />
          <div style={{ display: 'grid', gap: '1rem', minWidth: 0, overflowWrap: 'anywhere' }}>
            <header style={{ paddingRight: '2rem' }}>
              <small>
                {item.collection_name} / {chain} #{item.token_id}
              </small>
              <h1>{item.name}</h1>
            </header>
            {feature.description.tryable && (
              <>
                <button
                  disabled={!entered && !wearing}
                  onClick={() => {
                    if (wearing) feature.takeOffCollectible()
                    else feature.tryOnCollectible()
                    close()
                  }}
                >
                  {wearing ? 'Take it off' : entered ? 'Try it on' : 'Enter the parcel to try it on'}
                </button>
                {entered && <TryLook feature={feature} close={close} />}
              </>
            )}
            {item.description && <div style={{ maxHeight: '9rem', overflow: 'auto', whiteSpace: 'pre-line' }}>{item.description}</div>}
            {item.author && <small>By {avatarName(item.author as any)}</small>}
            <div>
              <a target="_blank" rel="noopener noreferrer" href={collectibleUrl(item)}>
                View collectible
              </a>{' '}
              /{' '}
              <a target="_blank" rel="noopener noreferrer" href={'https://opensea.io/assets/' + (item.chain_id == 137 ? 'matic' : 'ethereum') + '/' + item.collection_address + '/' + item.token_id}>
                OpenSea
              </a>
            </div>
          </div>
        </section>
      </>
    )
  }
}

export default function showCollectibleHTMLUi(collectible: CollectibleModel) {
  const xr = window.connector?.controls?.xr
  const item = collectible.description.collectible
  if (xr?.active && item) {
    const review = (image?: string) =>
      xr.active &&
      xr.review({
        title: item.name || 'Collectible',
        subtitle: [item.collection_name, '#' + item.token_id].filter(Boolean).join(' / '),
        text: [item.author && avatarName(item.author as any), item.description].filter(Boolean).join('\n'),
        image,
        action: { label: 'View link', run: () => window.ui?.openLink(collectibleUrl(item)) },
      })
    void artwork(collectible.collectibleWid).then(review, () => review())
    return
  }
  const { el, close } = openDialog('pointer-lock-close nft-view wearable-view')
  el.style.width = 'min(96vw, 52rem)'
  render(<CollectibleHTMLUi feature={collectible} close={close} />, el)
}
