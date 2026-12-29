import { isMobile } from '../../common/helpers/detector'
// ABOUTME: Texture loading with compressed texture support and CDN caching.
// ABOUTME: Compression services redirect to bucket objects after confirming they exist.

import config from '../../common/config'
import { isUgcTextureUrl } from '../../common/helpers/parcel-compile'
import { getGpuTextureFormat } from './gpu'
import { Metadata, metadataFromResponse } from './metadata-cache'
import { registerAnimation } from './animation'

type TextureData = {
  buffer: ArrayBuffer
  metadata: Metadata
}

export interface TextureOptions {
  transparent?: boolean
  stretch?: boolean
  pixelated?: boolean
  flipY?: boolean
  mipmaps?: boolean
  size?: 1024
  tag?: [number, number]
  retry?: boolean
}

type TextureUrls = {
  cachedUrl: string
  compressorUrl: string
}

const functionTrial = typeof window === 'undefined' ? '0' : new URLSearchParams(window.location.search).get('textureFunction')
const functionUrl = 'https://compressed.voxels.com/textures/compress'

// Prevent multiple parallel requests for the same URL
const currentFetches = new Map<string, Promise<TextureData>>()
const rejectedTextures = new Map<string, { until: number; error: Error }>()

const mobileBytes = new WeakMap<BABYLON.Scene, number>()
const TEXTURE_BYTES = Math.ceil((256 * 256 * 4 * 4) / 3)
const MOBILE_BYTES = 64 * 1024 * 1024
let previews = 0

export async function fetchTexture(scene: BABYLON.Scene, srcURL: string | null, signal: AbortSignal, options: TextureOptions = {}): Promise<BABYLON.Texture> {
  if (options.size && /\.gif(?:$|[?#])/i.test(srcURL || '')) options = { ...options, size: undefined }
  while (true) {
    signal.throwIfAborted()
    try {
      const texture = await textureAttempt(scene, srcURL, signal, options)
      if (signal.aborted) {
        texture.dispose()
        signal.throwIfAborted()
      }
      return texture
    } catch (error) {
      if (signal.aborted) throw error
      if ((error as any)?.permanent) return fetchNoImageTexture(scene)
      if (!options.retry) throw error
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer)
          reject(signal.reason)
        }
        const timer = setTimeout(
          () => {
            signal.removeEventListener('abort', abort)
            resolve()
          },
          Math.max(30000, (error as any)?.retryAfter || 0) + Math.random() * 3000,
        )
        signal.addEventListener('abort', abort, { once: true })
      })
    }
  }
}

async function textureAttempt(scene: BABYLON.Scene, srcURL: string | null, parent: AbortSignal, options: TextureOptions): Promise<BABYLON.Texture> {
  const signal = options.retry ? AbortSignal.any([parent, AbortSignal.timeout(15000)]) : parent
  if (!isMobile()) {
    try {
      return await loadTexture(scene, srcURL, signal, options)
    } catch (error: any) {
      parent.throwIfAborted()
      // The 256px WebP keeps the whole image. It can't replace a square crop or a GIF sheet.
      if (!options.retry || !options.stretch || options.size || error?.retryAfter || previews >= 4) throw error
      if (error?.name !== 'TimeoutError' && error?.status !== 502 && error?.status !== 504) throw error
      const key = srcURL?.match(/^(?:ugc:\/\/|https:\/\/ugc\.voxels\.com\/)(parcel\/\d+\/[\w-]+\.(?:png|jpe?g|webp|avif))(?:$|[?#])/i)?.[1]
      if (!key) throw error
      previews++
      try {
        const fallback = AbortSignal.any([parent, AbortSignal.timeout(5000)])
        // A cross-origin redirect sends Origin: null to UGC. Let the compressor create the file, then request it directly.
        const ready = await fetch(`https://compressed.voxels.com/${key}`, { redirect: 'manual', signal: fallback })
        if (ready.type !== 'opaqueredirect') throw error
        const texture = await fetchAndCreateTexture(scene, `https://ugc.voxels.com/${key}.mobile-v1.webp`, undefined, fallback, options)
        if (options.pixelated) texture.updateSamplingMode(1)
        return texture
      } catch {
        parent.throwIfAborted()
        throw error
      } finally {
        previews--
      }
    }
  }
  const used = mobileBytes.get(scene) || 0
  // The 1024px route always requests GPU block compression (at most one byte per texel).
  const highBytes = Math.ceil((1024 * 1024 * 4) / 3)
  if (options.size && used + highBytes > MOBILE_BYTES) options = { ...options, size: undefined }
  const tagBytes = options.tag ? options.tag[0] * options.tag[1] * 4 : 0
  if (options.tag && (!tagBytes || used + tagBytes > MOBILE_BYTES)) options = { ...options, tag: undefined }
  const fallback = options.size ? highBytes : /\.gif(?:$|[?#])/i.test(srcURL || '') ? TEXTURE_BYTES * 4 : TEXTURE_BYTES
  const bytes = options.tag ? Math.max(tagBytes, fallback) : fallback
  if (used + bytes > MOBILE_BYTES) {
    if (options.retry) throw new Error('Mobile texture budget full')
    return fetchNoImageTexture(scene)
  }
  mobileBytes.set(scene, used + bytes)
  const release = () => mobileBytes.set(scene, Math.max(0, (mobileBytes.get(scene) || 0) - bytes))
  try {
    const texture = await loadTexture(scene, srcURL, signal, options)
    texture.onDisposeObservable.addOnce(release)
    return texture
  } catch (err) {
    release()
    throw err
  }
}

async function loadTexture(scene: BABYLON.Scene, srcURL: string | null, signal: AbortSignal, options: TextureOptions): Promise<BABYLON.Texture> {
  const { transparent = false, stretch = true, pixelated = false } = options

  if (srcURL?.startsWith('ugc://')) srcURL = 'https://ugc.voxels.com/' + srcURL.slice(6)

  // Match the live, unmipped canvas. Verify the PNG dimensions before allocating GPU memory.
  if (options.tag && srcURL) {
    const [w, h] = options.tag
    if (w > 0 && h > 0 && w <= 2048 && h <= 1024) {
      const { buffer } = await fetchTextureData(srcURL, signal)
      const png = new DataView(buffer)
      if (buffer.byteLength >= 24 && png.getUint32(0) === 0x89504e47 && png.getUint32(16) === w && png.getUint32(20) === h) {
        return createTexture(scene, srcURL, buffer, true, false, Math.max(w, h))
      }
    }
  }

  if (functionTrial !== '0' && srcURL && /^https:\/\/ugc\.voxels\.com\/parcel\/\d+\/[\w-]+\.(png|jpe?g|webp|avif|gif)(?:$|[?#])/i.test(srcURL) && getGpuTextureFormat() === '.astc.ktx') {
    const size = options.size ?? (isMobile() && !/\.gif(?:$|[?#])/i.test(srcURL) ? 256 : 512)
    const key = new URL(srcURL).pathname.slice(1)
    const fit = stretch ? 'fill' : 'cover'
    const url = `${functionUrl}?key=${encodeURIComponent(key)}&width=${size}&height=${size}&fit=${fit}&format=astc&hint=.astc.ktx`
    try {
      const attempt = AbortSignal.any([signal, AbortSignal.timeout(10000)])
      const texture = await fetchAndCreateTexture(scene, url, undefined, attempt, options)
      if (pixelated) texture.updateSamplingMode(1)
      return texture
    } catch {
      signal.throwIfAborted()
      // Keep the existing compressor available during the Function trial.
    }
  }

  // Desktop UGC must use the compressed cache too; originals stall texture uploads.
  if (!options.size && isMobile() && srcURL && isUgcTextureUrl(srcURL)) {
    try {
      const hint = getGpuTextureFormat() === '.astc.ktx' ? '?hint=.astc.ktx' : ''
      const url = `https://compressed.voxels.com${new URL(srcURL).pathname}${hint}`
      const texture = await fetchAndCreateTexture(scene, url, undefined, signal, options)
      if (pixelated) texture.updateSamplingMode(1)
      return texture
    } catch (error) {
      if (options.retry) throw error
      return await fetchNoImageTexture(scene)
    }
  }

  const urls = getTextureUrls(srcURL, transparent, stretch, options.size)
  if (!urls) {
    if (options.retry) throw new Error('No image URL')
    return await fetchNoImageTexture(scene)
  }

  try {
    const texture = await fetchAndCreateTexture(scene, urls.cachedUrl, isMobile() ? undefined : urls.compressorUrl, signal, options)
    if (pixelated) {
      texture.updateSamplingMode(1)
    }
    return texture
  } catch (err) {
    if (options.retry) throw err
    return await fetchNoImageTexture(scene)
  }
}

export async function fetchAtlasTexture(scene: BABYLON.Scene): Promise<BABYLON.Texture> {
  try {
    return await fetchAndCreateTexture(scene, '/textures/atlas-ao' + getGpuTextureFormat())
  } catch (err) {
    console.error('Error loading default atlas texture', err)
    return new BABYLON.Texture(null, scene)
  }
}

export async function fetchNoImageTexture(scene: BABYLON.Scene): Promise<BABYLON.Texture> {
  const format = getGpuTextureFormat()
  return new Promise((resolve, reject) => {
    const texture: BABYLON.Texture = new BABYLON.Texture(
      `${process.env.ASSET_PATH}/images/no-image${format}?mips=1&hint=${format}`,
      scene,
      false,
      true,
      BABYLON.Texture.TRILINEAR_SAMPLINGMODE,
      () => setTimeout(() => resolve(texture), 2),
      reject,
    )
  })
}

export function createWhiteTexture(scene: BABYLON.Scene): BABYLON.Texture {
  return new BABYLON.Texture('data:image/gif;base64,R0lGODlhAQABAPAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', scene, true, false, BABYLON.Texture.NEAREST_SAMPLINGMODE)
}

/**
 * Build URL for the compressor service.
 * The compressor will compress the source image and upload to the CDN bucket.
 * Returns empty string if URL is invalid.
 */
export const buildCompressorUrl = (srcURL: string, transparent: boolean, stretch = false, size?: number | 'passthrough'): string => {
  try {
    srcURL = new URL(srcURL).toString()
  } catch (e) {
    return ''
  }

  if (!process.env.TEXTURE_HOST) {
    return srcURL
  }

  let url = `${process.env.TEXTURE_HOST}/compressed?url=${encodeURIComponent(srcURL)}`

  const mode = transparent ? 'transparent' : 'color'
  url += `&mode=${mode}`

  if (srcURL.match('.gif')) {
    url += '&gif=sheet'
  }

  if (stretch) {
    url += '&stretch=true'
  }

  if (size) {
    if (size === 'passthrough') {
      url += '&passthrough=true'
    } else {
      url += `&size=${size}`
    }
  }

  if (config.texture_cachebuster) {
    url += `&version=${config.texture_cachebuster}`
  }

  // Hint must be last so BabylonJS knows to load as compressed texture
  url += `&hint=${getGpuTextureFormat()}`

  return url
}

/**
 * Get both CDN bucket URL (cached) and compressor URL (fallback).
 * Returns null if source URL is invalid.
 */
function getTextureUrls(srcURL: string | null, transparent: boolean, stretch: boolean, size?: number | 'passthrough'): TextureUrls | null {
  if (!srcURL) {
    return null
  }

  if (isMobile()) {
    if (!process.env.TEXTURE_HOST) return null
    const url = buildCompressorUrl(srcURL, transparent, stretch, size ?? 256)
      .replace('&gif=sheet', '')
      .replace('&hint=', '&gif=first&hint=')
    return { cachedUrl: url, compressorUrl: url }
  }

  const compressorUrl = buildCompressorUrl(srcURL, transparent, stretch, size)
  return { cachedUrl: compressorUrl, compressorUrl: '' }
}

async function fetchAndCreateTexture(scene: BABYLON.Scene, url: string, backupURL?: string, signal?: AbortSignal, options: Pick<TextureOptions, 'flipY' | 'mipmaps' | 'size'> = {}): Promise<BABYLON.Texture> {
  const { flipY = true, mipmaps = true } = options

  const data = await fetchWithFallback(url, backupURL, signal)
  const sheet = data.metadata.columns === 4 && data.metadata.rows === 4 && data.metadata.frames === 16
  const texture = await createTexture(scene, url, data.buffer, flipY, mipmaps, sheet ? 512 : (options.size ?? 256))

  if (data?.metadata?.frames > 1) {
    registerAnimation(data.metadata, texture)
  }

  return texture
}

async function fetchWithFallback(url: string, backupURL: string | undefined, signal: AbortSignal | undefined): Promise<TextureData> {
  try {
    return await deduplicateFetch(url, signal)
  } catch (err) {
    if (signal?.aborted || !backupURL) {
      throw err
    }
    return await deduplicateFetch(backupURL, signal)
  }
}

async function deduplicateFetch(url: string, signal?: AbortSignal): Promise<TextureData> {
  const rejected = rejectedTextures.get(url)
  if (rejected && rejected.until > Date.now()) throw rejected.error
  if (rejected) rejectedTextures.delete(url)
  const existing = currentFetches.get(url)
  if (existing) {
    return existing
  }

  const fetchPromise = fetchTextureData(url, signal)
  currentFetches.set(url, fetchPromise)

  try {
    return await fetchPromise
  } finally {
    currentFetches.delete(url)
  }
}

async function fetchTextureData(url: string, signal?: AbortSignal): Promise<TextureData> {
  const response = await fetch(url, { method: 'GET', signal })
  if (!response.ok) {
    const retry = response.headers.get('Retry-After')
    const retryAfter = retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 0
    const permanent = [400, 404, 410, 413, 422].includes(response.status)
    const error = Object.assign(new Error(response.headers.get('x-error') || `${response.status} - unable to load texture`), { permanent, status: response.status, retryAfter })
    if (permanent) {
      if (rejectedTextures.size >= 1024) rejectedTextures.delete(rejectedTextures.keys().next().value!)
      rejectedTextures.set(url, { until: Date.now() + 60000, error })
    }
    throw error
  }
  return {
    buffer: await response.arrayBuffer(),
    metadata: metadataFromResponse(response),
  }
}

async function createTexture(scene: BABYLON.Scene | BABYLON.ThinEngine | null, url: string, buffer: ArrayBuffer, flipY: boolean, mipmaps: boolean, maxSize: number): Promise<BABYLON.Texture> {
  let texture: BABYLON.Texture
  await new Promise<void>((resolve, reject) => {
    texture = new BABYLON.Texture(`data:${url}`, scene, !mipmaps, flipY, BABYLON.Texture.TRILINEAR_SAMPLINGMODE, resolve, (_message, error) => reject(error || new Error('Texture decode failed')), buffer, true)
  }).catch((error) => {
    texture?.dispose()
    throw error
  })
  if (isMobile() && !url.startsWith('/textures/')) {
    const { width, height } = texture!.getSize()
    if (width > maxSize || height > maxSize) {
      texture!.dispose()
      throw new Error('Mobile texture exceeds size limit')
    }
  }
  return texture!
}
