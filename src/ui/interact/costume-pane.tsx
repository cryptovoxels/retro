import { useSignal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Costume } from '../../../common/messages/costumes'
import cachedFetch from '../../../web/src/helpers/cached-fetch'
import { wearCostume } from '../../../web/src/costumer/utils'
import { onListArrowKeys } from '../../../web/src/helpers/keynav'
import { app } from '../../../web/src/state'
import { lookDisplay } from '../../tools/look-display'
import CostumeTool from '../../tools/costume'

export function CostumePane({ onEdit }: { onEdit: () => void }) {
  const editing = useRef(false)
  const firstPerson = useRef(false)
  const previewVrm = useRef(false)
  const [costumes, setCostumes] = useState<Costume[] | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const highlighted = useSignal<number | null>(null)
  const worn = costumes?.find((c) => c.id === selected)
  const original = useRef<Costume | undefined>(undefined)
  const list = useRef<HTMLUListElement>(null)
  const wallet = app.state.wallet?.toLowerCase()

  const placing = useRef(false)
  const place = async () => {
    const parts = worn?.attachments
    if (!parts?.length || busy || placing.current) return
    const parcel = window.ui?.grid?.nearestEditableParcel()
    if (!parcel) {
      setError('Go to a parcel you can edit to place this look.')
      return
    }
    const free = parcel.budget.remaining('collectible-model')
    if (parts.length > free) {
      setError(`This look needs ${parts.length} collectible slots. You have ${free} left on this parcel.`)
      return
    }
    placing.current = true
    setBusy(true)
    setError('')
    try {
      const { template, bounds } = await lookDisplay(parts)
      if (!placing.current) return
      if (window.ui?.grid.nearestEditableParcel() !== parcel || !parcel.budget.hasBudgetForFeature(template).pass) {
        setError('The parcel or its available space changed. Try again.')
        return
      }
      window.ui.placeLook(template, bounds)
    } catch {
      setError('Could not load every wearable. Check the pieces and try again.')
    } finally {
      placing.current = false
      setBusy(false)
    }
  }

  const restore = () => {
    if (highlighted.value === null) return
    highlighted.value = null
    const avatar = window.connector?.persona?.avatar
    if (previewVrm.current) {
      previewVrm.current = false
      avatar?.clearPreview()
    } else avatar?.attachmentManager?.generateCostume(original.current, true)
  }

  const leave = (id: number, next: EventTarget | null) => {
    if (highlighted.value !== id) return
    if (next instanceof HTMLElement && next.parentElement === list.current) return
    restore()
  }

  useEffect(() => {
    const controls = window.connector?.controls
    const avatar = window.connector?.persona?.avatar
    const changedView = controls?.enterThirdPerson()
    firstPerson.current = !!changedView
    original.current = avatar?.attachmentManager?.costume ?? app.state.costume
    window.addEventListener('blur', restore)
    return () => {
      placing.current = false
      window.removeEventListener('blur', restore)
      if (editing.current) return
      restore()
      if (changedView) controls?.enterFirstPerson()
    }
  }, [])

  const preview = (costume: Costume) => {
    if (busy || highlighted.value === costume.id) return
    if (costume.id === selected) return restore()
    highlighted.value = costume.id
    const avatar = window.connector?.persona?.avatar
    if (avatar?.src) {
      previewVrm.current = true
      avatar.wearPreview(null)
    }
    avatar?.attachmentManager?.generateCostume(costume, true)
  }

  useEffect(() => {
    if (!app.signedIn || !wallet) return
    let cancelled = false
    Promise.all([cachedFetch(`/api/avatars/${wallet}/costumes`), cachedFetch(`/api/avatars/${wallet}.json`, { cache: 'reload' })])
      .then(async ([res, avatarRes]) => {
        const data = await res.json()
        const avatar = await avatarRes.json()
        if (!data.success) throw new Error('Could not load costumes')
        if (cancelled) return
        setCostumes(data.costumes)
        setSelected(avatar.avatar?.src ? null : (avatar.avatar?.costume_id ?? null))
      })
      .catch(() => {
        if (!cancelled) setError('Could not load costumes. Close and try again.')
      })
    return () => {
      cancelled = true
    }
  }, [wallet])

  useEffect(() => {
    list.current?.querySelector<HTMLElement>('.selected')?.focus({ preventScroll: true })
  }, [costumes])

  const wear = async (costume: Costume) => {
    if (!app.signedIn || busy || selected === costume.id) return
    setBusy(true)
    setError('')
    try {
      await wearCostume(costume)
      previewVrm.current = false
      original.current = costume
      setSelected(costume.id)
      highlighted.value = null
    } catch {
      setError('Could not wear that costume. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <h2>Costumes</h2>
      <div class="costume-actions">
        <button
          type="button"
          disabled={busy || !worn}
          onClick={() => {
            const avatar = window.connector?.persona?.avatar
            const controls = window.connector?.controls
            if (!worn || !avatar?.attachmentManager || !avatar.avatarMesh || !controls || !window.ui) return
            if (avatar.src || previewVrm.current || controls.vehicleFeature || controls.congaTarget) {
              setError('Leave your vehicle or conga and use the voxel avatar to edit a costume.')
              return
            }
            editing.current = true
            avatar.attachmentManager.generateCostume(original.current, true)
            if (firstPerson.current) controls.enterFirstPerson()
            onEdit()
            window.ui.setTool(new CostumeTool(worn))
            window.ui.setPane('costume')
          }}
        >
          Edit
        </button>
        {!!worn?.attachments?.length && (
          <button type="button" disabled={busy} onClick={place}>
            {placing.current ? 'Loading look...' : 'Place look in world'}
          </button>
        )}
        <a href="/avatar">Upload avatar</a>
        <a href="/wearables/new">Create wearable</a>
      </div>
      {error && <div role="alert">{error}</div>}
      {!costumes && !error && <div>Loading costumes...</div>}
      {costumes?.length === 0 && <div>No costumes yet.</div>}
      <ul ref={list} class="costume-list" aria-busy={busy} onKeyDown={onListArrowKeys}>
        {costumes?.map((costume) => (
          <li
            key={costume.id}
            role="button"
            tabIndex={0}
            class={(highlighted.value ?? selected) === costume.id ? 'selected' : ''}
            aria-pressed={selected === costume.id}
            aria-disabled={busy}
            onMouseEnter={() => preview(costume)}
            onMouseLeave={(e) => leave(costume.id, e.relatedTarget)}
            onFocus={() => preview(costume)}
            onBlur={(e) => leave(costume.id, e.relatedTarget)}
            onClick={() => wear(costume)}
          >
            {costume.name || `Costume #${costume.id}`}
          </li>
        ))}
      </ul>
    </section>
  )
}
