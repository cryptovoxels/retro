import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import cachedFetch from '../../../web/src/helpers/cached-fetch'
import { costumeLimit, type Costume } from '../../../common/messages/costumes'
import { requestThumb } from '../../../web/src/helpers/voxel-thumb'
import { wearableBackground } from '../../../web/src/components/wearable-icon'
import { wearableRendererUrl } from '../../../common/renderable/thumb-url'
import { route } from 'preact-router'
import type CollectibleModel from '../../features/collectible-model'
import { isLookPath, openDialog, playUrl } from '../../../common/helpers/ui-helpers'
import { HTMLUi } from './html-ui'
import { SUPPORTED_CHAINS_BY_ID } from '../../../common/helpers/chain-helpers'
import { avatarName } from '../../../common/messages/avatar-ref'

function artwork(id: string) {
  return requestThumb('/api/collectibles/' + id + '/vox', wearableBackground)
}

function WearableArt({ id, name }: { id: string; name: string }) {
  const fallback = wearableRendererUrl(id)
  const [src, show] = useState<string>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    artwork(id).then(
      (url) => {
        if (active) show(url)
      },
      () => {
        if (active) show(fallback)
      },
    )
    return () => {
      active = false
    }
  }, [id, attempt])
  return (
    <div style={{ display: 'grid', placeItems: 'center', aspectRatio: '1', minWidth: 0 }}>
      {src ? (
        <img style={{ display: 'block', width: '100%' }} src={src} alt={name} onError={() => show(src === fallback ? '' : fallback)} />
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

type Match = { hash: string; name: string }

async function matching(wid: string): Promise<Match[] | null> {
  if (!wid) return []
  try {
    const r = await cachedFetch('/api/looks?wid=' + encodeURIComponent(wid) + '&', { cache: 'reload' })
    const { looks } = await r.json()
    return Array.isArray(looks) ? looks : null
  } catch {
    return null
  }
}

const nearby = new Set<CollectibleModel>()
let shortcut: HTMLButtonElement | undefined
let watcher: BABYLON.Observer<BABYLON.Scene> | undefined

// One screen-space action for opted-in items. A separate plane per model obscures the shelf.
export function tryShortcut(feature: CollectibleModel) {
  nearby.add(feature)
  if (!shortcut) {
    const button = (shortcut = document.createElement('button'))
    button.style.cssText = 'position:fixed;bottom:5rem;left:50%;transform:translateX(-50%);max-width:90vw'
    let target: CollectibleModel | undefined
    button.onclick = () => {
      if (target && nearby.has(target)) void previewLook(target, matching(target.collectibleWid))
    }
    watcher = window.scene.onAfterRenderObservable.add((scene) => {
      if (scene.getFrameId() % 6) return
      const connector = window.connector
      const pos = connector?.persona?.avatar?.absolutePosition
      let closest: CollectibleModel | undefined
      if (pos && !document.pointerLockElement && !window.ui?.activeTool && !document.querySelector('.pointer-lock-close,.try-look,.overlay')) {
        let best = 3.5 ** 2
        for (const item of nearby) {
          if (item.parcel !== connector?.enteredParcel || !item.mesh || item.currentAvatar || !scene.activeCamera?.isInFrustum(item.mesh)) continue
          const d = BABYLON.Vector3.DistanceSquared(pos, item.mesh.absolutePosition)
          if (d < best) {
            closest = item
            best = d
          }
        }
      }
      if (closest === target && (!target || button.isConnected)) return
      target = closest
      if (!target) return button.remove()
      button.textContent = 'Try on ' + (target.collectible?.name || 'wearable')
      if (!button.isConnected) (document.querySelector('.client') || document.body).appendChild(button)
    })
  }
  return () => {
    nearby.delete(feature)
    if (nearby.size) return
    watcher?.remove()
    shortcut?.remove()
    shortcut = undefined
  }
}

function TryLook({ feature, close }: { feature: CollectibleModel; close: () => void }) {
  const wid = feature.collectibleWid
  const [matches, retry] = useState(() => matching(wid))
  const [rows, set] = useState<Match[] | null>([])
  useEffect(() => {
    let active = true
    matches.then((items) => {
      if (active) set(items)
    })
    return () => {
      active = false
    }
  }, [matches])
  const wearing = feature.currentAvatar?.isUser
  return (
    <>
      <button
        onClick={() => {
          close()
          if (wearing) feature.takeOffCollectible()
          else void previewLook(feature, matches)
        }}
      >
        {wearing ? 'Take off wearable' : 'Try it on'}
      </button>
      {!rows && (
        <button
          onClick={() => {
            set([])
            retry(matching(wid))
          }}
        >
          Retry matching looks
        </button>
      )}
      {rows?.map((row) => (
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

async function previewLook(feature: CollectibleModel, match: string | Promise<Match[] | null>) {
  const connector = window.connector
  const avatar = connector?.persona?.avatar
  const manager = avatar?.attachmentManager
  if (!connector || !avatar || !manager) return
  let hash = typeof match === 'string' ? match : undefined
  const fullLook = !!hash
  const name = feature.description.collectible?.name || 'Wearable'
  const panel = document.createElement('dialog')
  panel.className = 'try-look'
  panel.style.cssText = 'position:fixed;top:auto;bottom:5rem;min-width:0;max-width:95vw;transform:translateX(-50%)'
  const parent = document.querySelector('.client') || document.body
  parent.appendChild(panel)
  shortcut?.remove()
  if (isLookPath()) route(playUrl(), true)
  ;(window as any).engine?.setBlur?.(false)
  const original = manager.costume
  const attached = manager.attachments.slice()
  const vrm = avatar.src
  const controls = connector.controls
  const auto = controls.autoPerspective
  // Reacquiring the pointer normally forces first person.
  controls.autoPerspective = false
  const changedView = controls.enterThirdPerson()
  const canvas = document.getElementById('renderCanvas')
  const scene = window.scene
  const check = scene?.onBeforeRenderObservable.add(() => {
    if (!panel.isConnected || connector !== window.connector || avatar !== connector.persona?.avatar) done()
  })
  function escape(e: KeyboardEvent) {
    if (e.key === 'Escape' && !document.pointerLockElement) done()
  }
  let closed = false
  function done() {
    if (closed) return
    closed = true
    window.removeEventListener('keydown', escape)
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
    if (changedView) controls.enterFirstPerson()
    controls.autoPerspective = auto
    if (!document.querySelector('.pointer-lock-close,.overlay')) canvas?.focus({ preventScroll: true })
  }
  let preview: Costume | undefined
  scene?.onDisposeObservable.addOnce(done)
  panel.onclose = done
  window.addEventListener('dialogopen', done)
  window.addEventListener('keydown', escape)
  panel.show()
  canvas?.focus({ preventScroll: true })
  render(<button onClick={done}>Loading look... Cancel</button>, panel)
  try {
    if (typeof match !== 'string') {
      const rows = await match
      if (!panel.isConnected) return
      if (rows?.length === 1) hash = rows[0].hash
    }
    const data = hash
      ? await cachedFetch('/api/looks/' + hash)
          .then((r) => r.json())
          .catch(() => null)
      : null
    if (!panel.isConnected) return
    if (vrm) await avatar.wearPreview(null)
    if (!panel.isConnected) return
    const costume: Costume | undefined = data?.listing?.costume
    if (fullLook && !costume) throw Error()
    const item = costume?.attachments?.filter((p) => p.wid === feature.collectibleWid) || []
    if (!item.length) item.push(feature.createAttachment())
    const rest = (original?.attachments || []).filter((p) => !item.some((i) => i.bone === p.bone)).slice(0, costumeLimit - item.length)
    const single: Costume = { id: 0, name, wallet: original?.wallet, default_color: original?.default_color, skin: original?.skin || '', attachments: [...rest, ...item] }
    const selected = { fontWeight: 'bold', textDecoration: 'underline' }
    function change(full: boolean) {
      if (panel.contains(document.activeElement)) canvas?.focus({ preventScroll: true })
      const next = full && costume ? costume : single
      if (preview === next) return
      preview = next
      avatar?.attachmentManager?.generateCostume(preview, true)
      render(
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <div aria-live="polite">
            <strong>{next.name}</strong>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {costume && (
              <>
                <button aria-pressed={!full} style={!full ? selected : undefined} onClick={() => change(false)}>
                  Item only
                </button>
                <button aria-pressed={full} style={full ? selected : undefined} onClick={() => change(true)}>
                  Full look
                </button>
              </>
            )}
            {hash && (
              <button
                onClick={() => {
                  done()
                  route('/shop/looks/' + hash)
                }}
              >
                View set
              </button>
            )}
            <button onClick={done}>Take off</button>
          </div>
        </div>,
        panel,
      )
    }
    change(fullLook)
  } catch {
    if (panel.isConnected)
      render(
        <>
          Couldn't load preview.{' '}
          {hash && (
            <a href={'/shop/looks/' + hash} onClick={done}>
              Open in shop
            </a>
          )}{' '}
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
            {feature.description.tryable && (entered || feature.currentAvatar?.isUser ? <TryLook feature={feature} close={close} /> : <small>Enter the parcel to try it on</small>)}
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
