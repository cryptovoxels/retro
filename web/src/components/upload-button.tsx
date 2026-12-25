import { useRef, useState } from 'preact/hooks'
import { BoneNames } from '../../../common/messages/costumes'
import { WearableCategory } from '../../types'
import { invalidateUrl } from '../helpers/cached-fetch'
import { app } from '../state'
import { PanelType } from './panel'

type UploadResult = {
  success: boolean
  error?: string
  asset?: { id: string }
  wearable?: { id: string }
}

type Row = {
  id: number
  name: string
  result?: UploadResult
}

const isVox = (f: File) => f.name.toLowerCase().endsWith('.vox')

type Props = { targetCollectionId?: number | null; onUpload?: () => void }

export async function uploadAsset(fields: FormData) {
  const r = await fetch('/api/assets/upload', { method: 'POST', body: fields, credentials: 'include' })
  const result: UploadResult = await r.json()
  if (!r.ok || !result.success || (fields.has('collection_id') && !result.wearable?.id)) throw new Error(result.error || 'Upload failed')
  invalidateUrl('/api/assets*')
  invalidateUrl(`/api/avatars/${app.wallet?.toLowerCase()}/assets*`)
  return result
}

export default function UploadButton({ targetCollectionId, onUpload }: Props) {
  const [uploads, setUploads] = useState<Row[]>([])
  const [dragActive, setDragActive] = useState(false)
  const details = useRef<HTMLFormElement>(null)
  const nextId = useRef(0)

  async function queueFiles(files?: FileList | null, asset?: string) {
    const input = asset ? [asset] : Array.from(files || []).filter(isVox)
    if (!input.length) return app.showSnackbar?.('Only .vox files are accepted', PanelType.Warning)
    const rows = input.map((file) => ({ id: ++nextId.current, name: typeof file === 'string' ? file : file.name }))
    setUploads((prev) => [...prev, ...rows])
    const fields = new FormData(details.current || undefined)
    fields.delete('asset')
    let refresh = false
    for (const [i, file] of input.entries()) {
      if (targetCollectionId) fields.set('collection_id', String(targetCollectionId))
      if (typeof file === 'string') fields.set('asset_id', file)
      else fields.set('file', file)
      let result: UploadResult
      try {
        result = await uploadAsset(fields)
        refresh = true
      } catch (e: any) {
        result = { success: false, error: e.message || 'Upload failed' }
      }
      setUploads((prev) => prev.map((row) => (row.id === rows[i].id ? { ...row, result } : row)))
    }
    if (!refresh) return
    onUpload?.()
  }

  const onInputChange = (e: Event) => {
    const t = e.target as HTMLInputElement
    queueFiles(t.files)
    t.value = ''
  }

  return (
    <div class="upload-button">
      <h3>{targetCollectionId ? 'upload wearables' : 'upload assets'}</h3>
      {targetCollectionId && (
        <form
          ref={details}
          onSubmit={(e) => {
            e.preventDefault()
            const link = (e.currentTarget.elements.namedItem('asset') as HTMLInputElement).value.trim()
            if (link) void queueFiles(null, link.split(/[?#]/)[0].split('/').filter(Boolean).pop())
          }}
        >
          <details>
            <summary>wearable details</summary>
            <div class="f">
              <label>Category</label>
              <select name="category">
                {Object.values(WearableCategory).map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
              <label>Attach to</label>
              <select name="default_bone">
                <option value="">category default</option>
                {BoneNames.filter((b) => !b.includes('index')).map((b) => (
                  <option key={b}>{b}</option>
                ))}
              </select>
              <label>Description</label>
              <input name="description" />
            </div>
          </details>
          <details>
            <summary>use an existing asset</summary>
            <div class="f">
              <label>
                Link from <a href={`/u/${app.wallet}/assets`}>your assets</a>
              </label>
              <input name="asset" required />
              <button type="submit">Create wearable</button>
            </div>
          </details>
        </form>
      )}

      <div
        class={'asset-vox-drop' + (dragActive ? ' asset-vox-drop-active' : '')}
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setDragActive(true)
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setDragActive(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setDragActive(false)
          queueFiles(e.dataTransfer?.files)
        }}
      >
        <input type="file" name="upload-btn" multiple id="upload-btn" accept=".vox" onChange={onInputChange} />
      </div>

      <ul>
        {uploads
          .filter(({ result }) => !result?.wearable)
          .map(({ id, name, result }) => (
            <li key={id}>{!result ? `${name}...` : result.success ? <a href={`/assets/${result.asset?.id}`}>{name}</a> : `${name} - ${result.error}`}</li>
          ))}
      </ul>
    </div>
  )
}
