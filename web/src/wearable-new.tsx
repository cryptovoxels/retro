import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { route } from 'preact-router'
import { collectionChains, maxEditions, validEditions } from '../../common/helpers/chain-helpers'
import { BoneNames } from '../../common/messages/costumes'
import { WearableCategory } from '../types'
import { Login } from './auth/login'
import { CollectionFields, createCollection, newCollection, useParcel } from './collections-new'
import { uploadAsset } from './components/upload-button'
import VoxelImage from './components/voxel-image'
import Icon from './components/icons/icons'
import { Fitting, initialFit } from './costumer/fitting'
import cachedFetch, { invalidateUrl } from './helpers/cached-fetch'
import { deployCollection, mintWearable, pendingTx } from './helpers/mint-collection'
import { app, AppEvent } from './state'

type Collection = { id: number; name: string; chainid: number; address: string; type: string }
const parts: Record<string, string> = { spine: 'Waist', spine1: 'Torso', spine2: 'Chest', headtop_end: 'Top of head', upleg: 'thigh', leg: 'shin', toebase: 'toes' }

function part(bone: string) {
  const side = bone.match(/^(left|right)/)?.[0] || ''
  const name = bone.slice(side.length)
  return (side ? side[0].toUpperCase() + side.slice(1) + ' ' : '') + (parts[name] || (side ? name : name[0].toUpperCase() + name.slice(1)))
}

export default function WearableNew({ collection }: { path?: string; collection?: string }) {
  const [wallet, setWallet] = useState(app.wallet)
  useLayoutEffect(() => {
    const update = () => setWallet(app.wallet)
    app.on(AppEvent.Change, update)
    return () => {
      app.off(AppEvent.Change, update)
    }
  }, [])
  if (!wallet) return <Login reason="create a wearable" />
  return <Creator key={wallet + collection} wallet={wallet} collection={Number(collection)} />
}

function Creator({ wallet, collection }: { wallet: string; collection: number }) {
  const [list, setList] = useState<Collection[]>()
  const [id, select] = useState(collection || 0)
  const [fresh, change] = useState(newCollection)
  const [file, setFile] = useState<File>()
  const [ready, setReady] = useState(false)
  const [thumb, setThumb] = useState<{ src: string; background: string }>()
  const [name, setName] = useState('')
  const [bone, attach] = useState('head')
  const [fit, setFit] = useState(initialFit('head'))
  const [category, categorize] = useState(WearableCategory.Accessory)
  const [description, describe] = useState('')
  const [editions, setEditions] = useState('1')
  const [review, setReview] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const parcel = useParcel()

  useEffect(() => {
    if (!file || !ready || !URL.createObjectURL) return
    const src = URL.createObjectURL(file)
    setThumb({ src, background: getComputedStyle(document.documentElement).getPropertyValue('--hover') })
    return () => URL.revokeObjectURL(src)
  }, [file, ready])

  useEffect(() => {
    cachedFetch(`/api/collections?owner=${wallet}&limit=1000`, undefined, 5)
      .then((r) => r.json())
      .then(({ collections }) => {
        const mine = collections.filter((c: Collection) => c.type === 'ERC1155' && collectionChains[c.chainid])
        setList(mine)
        select(collection || mine[0]?.id || 0)
      })
      .catch(() => setError('Could not load your collections. Reload to try again.'))
  }, [])

  const current = list?.find((c) => c.id === id)
  const network = collectionChains[current?.chainid ?? fresh.chainid].name
  const count = /^\d+$/.test(editions) ? Number(editions) : 0
  const valid = validEditions(count)
  const canSave = !!(ready && name.trim() && list && (id ? current : parcel.canCreate && fresh.name.trim()))
  const sync = current?.address ? draft && pendingTx(`/api/wearables/${draft}/minted`) : id && pendingTx(`/api/collections/${id}/deployed`)

  function choose(file?: File) {
    if (!file || busy || review) return
    setReady(false)
    setFile(file)
    setError('')
    const title = file.name
      .replace(/\.vox$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim()
    setName(title.charAt(0).toUpperCase() + title.slice(1))
    setFit(initialFit(bone))
  }

  async function save(mint: boolean) {
    if (busy || !canSave || !file || (mint && !valid)) return
    setError('')
    setBusy('Saving...')
    let c = current
    let wid = draft
    try {
      if (!c) {
        const id = await createCollection(fresh)
        c = { ...fresh, name: fresh.name.trim(), id, type: 'ERC1155', address: '' }
        setList([...list!, c])
        select(id)
      }
      if (!form.current || app.wallet !== wallet) return
      if (!wid) {
        const fields = new FormData()
        fields.set('file', file)
        fields.set('collection_id', String(c.id))
        fields.set('name', name.trim())
        fields.set('description', description)
        fields.set('category', category)
        fields.set('default_bone', bone)
        fields.set('default_settings', JSON.stringify(fit))
        wid = (await uploadAsset(fields)).wearable!.id
        setDraft(wid)
        invalidateUrl('/api/collections*')
      }
      if (!form.current || app.wallet !== wallet) return
      if (!mint) return route(`/collections/${c.id}`)
      if (!c.address) {
        setBusy(sync ? 'Syncing...' : 'Deploying...')
        const { address } = await deployCollection(c)
        setList((rows) => rows?.map((row) => (row.id === c?.id ? { ...row, address } : row)))
        invalidateUrl('/api/collections*')
        return
      }
      setBusy(sync ? 'Syncing...' : 'Minting...')
      const { token_id } = await mintWearable(c, wid, count)
      invalidateUrl('/api/collections*')
      invalidateUrl(`/api/avatars/${wallet.toLowerCase()}/assets*`)
      if (form.current) route(`/collections/${c.id}/collectibles/${token_id}`)
    } catch (e: any) {
      setError(e.code === 'ACTION_REJECTED' || e.code === 4001 ? 'Wallet request cancelled. You can try again.' : e.shortMessage || e.message || 'Could not save wearable.')
      if (!wid) setReview(false)
    } finally {
      setBusy('')
    }
  }

  return (
    <section class="wearable-creator">
      <h1>
        <Icon name="assets" /> Create wearable
      </h1>
      <div>
        <Fitting file={file} bone={bone} fit={fit} change={setFit} ready={setReady} locked={review || !!busy} />
        <form
          ref={form}
          onSubmit={(e) => {
            e.preventDefault()
            if (review) void save(true)
            else if (canSave && valid) {
              setError('')
              setReview(true)
            }
          }}
        >
          {review ? (
            <>
              <h2>review mint</h2>
              <p>
                <strong>{name.trim()}</strong>
                <br />
                {count.toLocaleString()} {count === 1 ? 'edition' : 'editions'} in {current?.name || fresh.name} on {network}
              </p>
              {!current && fresh.description && <p>{fresh.description}</p>}
              <p>{sync ? 'Check the transaction you already sent.' : current?.address ? 'Confirm the mint and network fee in your wallet.' : 'Deploy this collection once, then confirm the mint. Each step has a network fee.'}</p>
              <button type="submit" class="active" disabled={!!busy}>
                {busy || (current?.address ? (sync ? 'Sync mint' : 'Confirm mint') : sync ? 'Sync deployment' : 'Deploy collection')}
              </button>{' '}
              {draft ? (
                <a href={`/collections/${id}`}>View saved draft</a>
              ) : (
                <button type="button" disabled={!!busy} onClick={() => setReview(false)}>
                  Back
                </button>
              )}
            </>
          ) : (
            <fieldset disabled={!!busy}>
              <label
                class="fit-row"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  choose(e.dataTransfer?.files[0])
                }}
              >
                {ready && thumb && <VoxelImage key={thumb.src} {...thumb} />}
                <span>
                  <strong>Drop a .vox file</strong>
                  {file && <small>{file.name}</small>}
                </span>
                <input
                  type="file"
                  accept=".vox"
                  onChange={(e) => {
                    choose(e.currentTarget.files?.[0])
                    e.currentTarget.value = ''
                  }}
                />
                <u>Choose file</u>
              </label>
              <div class="f">
                <label for="wearable-name">Name</label>
                <input type="text" id="wearable-name" value={name} required onInput={(e) => setName(e.currentTarget.value)} />
              </div>
              <div class="fit-row">
                <div class="f">
                  <label for="wearable-bone">Attach to</label>
                  <select
                    id="wearable-bone"
                    value={bone}
                    onChange={(e) => {
                      const next = e.currentTarget.value
                      if (fit.position.every((v, i) => v === initialFit(bone).position[i])) setFit({ ...fit, position: initialFit(next).position })
                      attach(next)
                    }}
                  >
                    {BoneNames.filter((b) => !/index|toe_end/.test(b)).map((b) => (
                      <option value={b}>{part(b)}</option>
                    ))}
                  </select>
                </div>
                <div class="f">
                  <label for="editions">Editions</label>
                  <input id="editions" type="text" inputMode="numeric" value={editions} onInput={(e) => setEditions(e.currentTarget.value)} />
                </div>
              </div>
              {!valid && <small role="alert">Enter a whole number from 1 to {maxEditions.toLocaleString()}.</small>}
              <details>
                <summary>Wearable category &amp; description</summary>
                <div class="f">
                  <label for="wearable-category">Category</label>
                  <select id="wearable-category" value={category} onChange={(e) => categorize(e.currentTarget.value as WearableCategory)}>
                    {Object.values(WearableCategory).map((c) => (
                      <option>{c}</option>
                    ))}
                  </select>
                  <label for="wearable-description">Description</label>
                  <textarea id="wearable-description" value={description} onInput={(e) => describe(e.currentTarget.value)} />
                </div>
              </details>
              {list ? (
                <>
                  <div class="f">
                    <label for="wearable-collection">Collection</label>
                    <select id="wearable-collection" value={id} onChange={(e) => select(Number(e.currentTarget.value))}>
                      {!!id && !current && (
                        <option value={id} disabled>
                          Choose your collection
                        </option>
                      )}
                      {list.map((c) => (
                        <option value={c.id}>
                          {c.name} ({collectionChains[c.chainid].name})
                        </option>
                      ))}
                      <option value="0">+ New collection</option>
                    </select>
                  </div>
                  {!id && (parcel.canCreate ? <CollectionFields value={fresh} change={change} /> : <p>{parcel.error || (parcel.canCreate === null ? 'Checking parcels...' : 'You need a minted parcel to create a collection.')}</p>)}
                </>
              ) : (
                !error && <p>Loading collections...</p>
              )}
              <button type="submit" class="active" disabled={!canSave || !valid}>
                {valid ? `Mint ${count === 1 ? '' : count.toLocaleString() + ' '}on ${network}` : 'Mint'}
              </button>{' '}
              <button type="button" class="secondary" disabled={!canSave} onClick={() => save(false)}>
                {busy || 'Save draft'}
              </button>
            </fieldset>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      </div>
    </section>
  )
}
