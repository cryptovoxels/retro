import { encodeMedia } from './encode-media'
import { app } from '../../web/src/state'
import { generateFileName, parcelUgcKey, parcelUgcUrl, UGC_CACHE, ugcKey, UploadMediaType } from './ugc-upload-keys'

export type { UploadMediaType } from './ugc-upload-keys'
export { generateFileName, parcelUgcKey, parcelUgcUrl, ugcKey } from './ugc-upload-keys'

export const onBeginUpload: BABYLON.Observable<File> = new BABYLON.Observable()
export const onCompleteUpload: BABYLON.Observable<File> = new BABYLON.Observable()
export const onFailUpload: BABYLON.Observable<File> = new BABYLON.Observable()

export type UploadMediaResult =
  | {
      success: true
      location: string
    }
  | {
      success: false
      error: string
    }

const uploaded = new Set<string>()

async function prepare(file: File, mediaType: UploadMediaType, lossless = false) {
  const wallet = app.state.wallet
  if (!wallet) throw new Error('cant upload missing wallet')
  if (!lossless && (mediaType === 'parcel-content' || mediaType === 'assetlibrary')) file = await encodeMedia(file)
  const name = await generateFileName(file, mediaType, wallet)
  return { key: ugcKey(wallet, mediaType, name), name, file }
}

async function requestPresign(name: string, file: File, mediaType: UploadMediaType, parcelId?: number) {
  const res = await fetch('/api/ugc/presign', {
    signal: AbortSignal.timeout(30000),
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      contentType: file.type || 'application/octet-stream',
      contentLength: file.size,
      mediaType,
      parcelId,
    }),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.success || (!data.exists && !data.uploadUrl)) {
    const reason = res.status === 401 ? 'Sign in again to upload.' : `Could not start upload (HTTP ${res.status}). Try again.`
    return { success: false as const, error: data?.error || reason }
  }
  return {
    success: true as const,
    exists: !!data.exists,
    uploadUrl: data.uploadUrl as string | undefined,
    key: data.key as string,
  }
}

export async function uploadMedia(file: File, mediaType: UploadMediaType = 'parcel-content', lossless = false): Promise<UploadMediaResult> {
  onBeginUpload.notifyObservers(file)
  try {
    const { name, key, file: body } = await prepare(file, mediaType, lossless)
    const location = `ugc://${key}`

    if (uploaded.has(key)) {
      onCompleteUpload.notifyObservers(file)
      return { success: true, location }
    }

    const presigned = await requestPresign(name, body, mediaType)
    if (!presigned.success) {
      onFailUpload.notifyObservers(file)
      return presigned
    }

    if (presigned.exists) {
      uploaded.add(key)
      onCompleteUpload.notifyObservers(file)
      return { success: true, location }
    }

    const put = await fetch(presigned.uploadUrl!, {
      method: 'PUT',
      headers: {
        'Content-Type': body.type || 'application/octet-stream',
        'Cache-Control': UGC_CACHE,
        'x-amz-acl': 'public-read',
      },
      body,
    })

    if (!put.ok) {
      onFailUpload.notifyObservers(file)
      return { success: false, error: 'upload failed' }
    }

    uploaded.add(key)
    onCompleteUpload.notifyObservers(file)
    return { success: true, location }
  } catch (ex) {
    onFailUpload.notifyObservers(file)
    throw ex
  }
}

export async function uploadParcelBytes(parcelId: number, name: string, bytes: ArrayBuffer | Uint8Array, contentType: string): Promise<UploadMediaResult> {
  const key = parcelUgcKey(parcelId, name)
  const location = parcelUgcUrl(parcelId, name)
  const body = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)

  if (uploaded.has(key)) {
    return { success: true, location }
  }

  const presigned = await fetch('/api/ugc/presign', {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      contentType,
      contentLength: body.byteLength,
      mediaType: 'parcel-content',
      parcelId,
    }),
  }).then((r) => r.json())

  if (!presigned.success) {
    return { success: false, error: presigned.error || 'presign failed' }
  }

  if (presigned.exists) {
    uploaded.add(key)
    return { success: true, location }
  }

  const put = await fetch(presigned.uploadUrl as string, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType,
      'Cache-Control': UGC_CACHE,
      'x-amz-acl': 'public-read',
    },
    body,
  })

  if (!put.ok) {
    return { success: false, error: 'upload failed' }
  }

  uploaded.add(key)
  return { success: true, location }
}

export async function uploadWithProgress(file: File, onProgress: (pct: number) => void, mediaType: UploadMediaType = 'parcel-content'): Promise<UploadMediaResult> {
  onBeginUpload.notifyObservers(file)

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const {
      name,
      key,
      file: body,
    } = await Promise.race([
      prepare(file, mediaType),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('File preparation timed out. Try a smaller file.')), 120000)
      }),
    ])
    clearTimeout(timer)
    const location = `ugc://${key}`

    if (uploaded.has(key)) {
      onProgress(100)
      onCompleteUpload.notifyObservers(file)
      return { success: true, location }
    }

    const presigned = await requestPresign(name, body, mediaType)
    if (!presigned.success) {
      onFailUpload.notifyObservers(file)
      return presigned
    }

    if (presigned.exists) {
      uploaded.add(key)
      onProgress(100)
      onCompleteUpload.notifyObservers(file)
      return { success: true, location }
    }

    return await new Promise<UploadMediaResult>((resolve) => {
      const xhr = new XMLHttpRequest()
      const fail = (error: string) => {
        onFailUpload.notifyObservers(file)
        resolve({ success: false, error })
      }
      const resetTimeout = () => {
        clearTimeout(timer)
        timer = setTimeout(() => xhr.abort(), 60000)
      }
      xhr.open('PUT', presigned.uploadUrl!)
      xhr.setRequestHeader('Content-Type', body.type || 'application/octet-stream')
      xhr.setRequestHeader('Cache-Control', UGC_CACHE)
      xhr.setRequestHeader('x-amz-acl', 'public-read')
      xhr.upload.onprogress = (e) => {
        resetTimeout()
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          uploaded.add(key)
          onCompleteUpload.notifyObservers(file)
          resolve({ success: true, location })
        } else {
          fail(`Upload rejected (HTTP ${xhr.status}). Try again.`)
        }
      }
      xhr.onerror = () => fail('Upload failed. Check your connection and try again.')
      xhr.onabort = () => fail('Upload stopped responding. Try again.')
      xhr.onloadend = () => clearTimeout(timer)
      xhr.send(body)
      resetTimeout()
    })
  } catch (ex) {
    clearTimeout(timer)
    onFailUpload.notifyObservers(file)
    if (ex instanceof Error && ex.name === 'TimeoutError') return { success: false, error: 'Upload request timed out. Try again.' }
    if (ex instanceof TypeError) return { success: false, error: 'Could not start upload. Check your connection and try again.' }
    return { success: false, error: ex instanceof Error ? ex.message : 'Upload failed. Try again.' }
  }
}
