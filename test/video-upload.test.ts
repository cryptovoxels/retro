import { afterEach, expect, test, vi } from 'vitest'
import { encodeMedia } from '../common/helpers/encode-media'
import { uploadWithProgress } from '../common/helpers/upload-media'

vi.mock('../web/src/state', () => ({ app: { state: { wallet: '0xabc' } } }))
const { duration, dispose } = vi.hoisted(() => ({ duration: vi.fn(), dispose: vi.fn() }))
vi.mock('mediabunny', () => ({
  ALL_FORMATS: [],
  BlobSource: class {},
  Input: class {
    getPrimaryVideoTrack = () => ({ codec: 'avc' })
    getPrimaryAudioTrack = () => ({ codec: 'aac' })
    computeDuration = duration
    dispose = dispose
  },
  BufferTarget: class {},
  Conversion: {},
  Mp4OutputFormat: class {},
  Output: class {},
}))

function clip(name: string) {
  const file = new File(['test'], name, { type: 'video/mp4' })
  file.arrayBuffer = async () => new Uint8Array([1, 2, 3, 4]).buffer
  return file
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('an H.264 and AAC MP4 skips transcoding and releases the input', async () => {
  const file = clip('video.MP4')
  expect(await encodeMedia(file)).toBe(file)
  expect(dispose).toHaveBeenCalled()
  expect(duration).not.toHaveBeenCalled()
})

test('a plain text presign error reaches the picker', async () => {
  vi.stubGlobal('fetch', async () => new Response('Forbidden', { status: 403 }))
  expect(await uploadWithProgress(clip('denied.mp4'), vi.fn())).toMatchObject({ success: false, error: expect.stringContaining('403') })
})

test('a stuck file read times out before requesting storage', async () => {
  vi.useFakeTimers()
  const file = clip('slow.mp4')
  file.arrayBuffer = () => new Promise(() => {})
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const upload = uploadWithProgress(file, vi.fn())
  await vi.advanceTimersByTimeAsync(120001)
  expect(await upload).toMatchObject({ success: false, error: expect.stringContaining('timed out') })
  expect(fetch).not.toHaveBeenCalled()
})

test('progress resets the stall timer and a timed-out PUT can be retried', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async () => Response.json({ success: true, uploadUrl: 'https://storage.example/upload' }))
  const requests: XMLHttpRequest[] = []
  const send = vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(function (this: XMLHttpRequest) {
    requests.push(this)
  })
  vi.spyOn(XMLHttpRequest.prototype, 'abort').mockImplementation(function (this: XMLHttpRequest) {
    this.dispatchEvent(new ProgressEvent('abort'))
    this.dispatchEvent(new ProgressEvent('loadend'))
  })
  const file = clip('retry.mp4')
  const progress = vi.fn()
  const upload = uploadWithProgress(file, progress)
  await vi.advanceTimersByTimeAsync(50000)
  const xhr = requests[0]
  xhr.upload.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: 2, total: 4 }))
  expect(progress).toHaveBeenCalledWith(50)
  await vi.advanceTimersByTimeAsync(50000)
  expect(xhr.abort).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(10001)
  expect(await upload).toMatchObject({ success: false, error: expect.stringContaining('Try again') })

  const retry = uploadWithProgress(file, progress)
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][0]).toBe(file)
  const next = requests[1]
  Object.defineProperty(next, 'status', { value: 200 })
  next.dispatchEvent(new ProgressEvent('load'))
  next.dispatchEvent(new ProgressEvent('loadend'))
  expect(await retry).toEqual({ success: true, location: expect.stringMatching(/^ugc:\/\/0xabc\/retry_\w+\.mp4$/) })
})
