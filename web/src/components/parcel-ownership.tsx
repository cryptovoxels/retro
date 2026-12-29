import { useEffect, useState } from 'preact/hooks'
import type { ParcelWithMintednessRecord } from '../../../common/messages/parcel'
import cachedFetch from '../helpers/cached-fetch'
import { app } from '../state'

type Props = {
  id: number
  auto?: boolean
  onRefresh: (parcel: ParcelWithMintednessRecord) => void
}

export function ParcelOwnership({ id, auto, onRefresh }: Props) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [controller] = useState(() => new AbortController())

  async function refresh() {
    if (busy) return
    setBusy(true)
    setMessage('')
    const opts = { cache: 'reload', signal: controller.signal } as const
    try {
      const result = await (await cachedFetch(`/api/parcels/${id}/query`, opts)).json()
      if (!result.success) throw new Error()
      const { parcel } = await (await cachedFetch(`/api/parcels/${id}.json`, opts)).json()
      if (controller.signal.aborted) return
      if (!parcel) throw new Error()
      onRefresh(parcel)
      setMessage(
        app.isOwner(parcel.owner)
          ? 'You own this parcel. You can edit it now.'
          : app.signedIn
            ? 'This wallet is not listed as the owner yet. Check that you signed in with the wallet you used to buy it, then try again in a minute.'
            : 'Ownership refreshed. Sign in with the wallet you used to buy this parcel.',
      )
    } catch {
      setMessage('Could not check ownership. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (auto) void refresh()
    return () => controller.abort()
  }, [])

  return (
    <>
      <button type="button" disabled={busy} onClick={refresh}>
        {busy ? 'Checking ownership...' : 'Refresh ownership'}
      </button>
      {message && <p role="status">{message}</p>}
    </>
  )
}
