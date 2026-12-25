import { Login } from './auth/login'
import { Ethereum, Polygon } from '../../common/helpers/chain-helpers'
import { useEffect, useState } from 'preact/hooks'
import { app } from './state'
import { fetchOptions } from './utils'
import cachedFetch, { invalidateUrl } from './helpers/cached-fetch'

export const newCollection = { name: '', description: '', chainid: Polygon }

export async function createCollection(collection: typeof newCollection) {
  const r = await fetch('/api/collections', fetchOptions(undefined, JSON.stringify(collection))).then((r) => r.json())
  if (!r.success || !r.collection_id) throw new Error(r.message || 'Could not create collection')
  invalidateUrl('/api/collections*')
  return r.collection_id as number
}

export function CollectionFields({ value, change }: { value: typeof newCollection; change: (c: typeof newCollection) => void }) {
  return (
    <>
      <div class="f">
        <label for="collection-name">Collection name</label>
        <input id="collection-name" type="text" required value={value.name} onInput={(e) => change({ ...value, name: e.currentTarget.value })} />
      </div>
      <div class="f">
        <label for="collection-chain">Network</label>
        <select id="collection-chain" value={value.chainid} onChange={(e) => change({ ...value, chainid: Number(e.currentTarget.value) })}>
          <option value={Polygon}>Polygon</option>
          <option value={Ethereum}>Ethereum</option>
        </select>
        <small>All wearables in this collection use this network.</small>
      </div>
      <div class="f">
        <label for="collection-description">Collection description (optional)</label>
        <textarea id="collection-description" value={value.description} onInput={(e) => change({ ...value, description: e.currentTarget.value })} />
      </div>
    </>
  )
}

export function useParcel() {
  const [canCreate, setCanCreate] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!app.signedIn || !app.wallet) {
      setCanCreate(false)
      return
    }
    let active = true
    setCanCreate(null)
    setError(null)
    cachedFetch(`/api/wallet/${app.wallet}/parcels.json`, fetchOptions(), 5)
      .then((r) => r.json())
      .then((d) => {
        if (active) setCanCreate(d.parcels?.some((p: any) => p.minted === true) || false)
      })
      .catch(() => {
        if (active) setError('Could not check your parcels. Reload to try again.')
      })
    return () => {
      active = false
    }
  }, [app.signedIn, app.wallet])

  return { canCreate, error }
}

export default function CollectionsNew({ path }: { path?: string }) {
  const [collection, change] = useState(newCollection)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const parcel = useParcel()
  if (!app.signedIn) return <Login reason="create a collection" />

  async function submit(e: Event) {
    e.preventDefault()
    if (submitting || !collection.name.trim()) return
    setSubmitting(true)
    setError(null)
    try {
      window.location.href = `/collections/${await createCollection(collection)}`
    } catch (e: any) {
      setError(e.message || 'Could not create collection')
      setSubmitting(false)
    }
  }

  if (parcel.canCreate === null) return <p>{parcel.error || 'Loading...'}</p>

  if (!parcel.canCreate) {
    return (
      <section>
        <hgroup>
          <h1>New Collection</h1>
          <p>
            you need a minted parcel to create a collection. <a href="/parcels">see parcels</a>
          </p>
        </hgroup>
      </section>
    )
  }

  return (
    <section>
      <hgroup>
        <h1>New Collection</h1>
      </hgroup>

      <article>
        <form onSubmit={submit}>
          <CollectionFields value={collection} change={change} />
          {error && <p>{error}</p>}
          <button type="submit" disabled={submitting || !collection.name.trim()}>
            {submitting ? 'Creating...' : 'Create'}
          </button>
        </form>
      </article>
    </section>
  )
}
