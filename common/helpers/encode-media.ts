const MAX_UPLOAD = 50 * 1024 * 1024

export const videoName = (name: string) => /\.(mov|mp4)$/i.test(name)
export const audioName = (name: string) => /\.(mp3|wav|m4a)$/i.test(name)
export const imageName = (name: string) => /\.(png|jpe?g|gif|webp)$/i.test(name)

function renamed(blob: Blob, name: string, ext: string) {
  return new File([blob], name.replace(/\.[^.]+$/, '.' + ext), { type: blob.type })
}

async function animated(file: File) {
  if (/\.gif$/i.test(file.name)) {
    const Decoder = (globalThis as any).ImageDecoder
    if (!Decoder) return true
    const decoder = new Decoder({ data: file.stream(), type: 'image/gif' })
    try {
      await decoder.tracks.ready
      return decoder.tracks.selectedTrack?.animated !== false
    } finally {
      decoder.close()
    }
  }
  if (/\.webp$/i.test(file.name)) {
    const bytes = new Uint8Array(await file.slice(12, 21).arrayBuffer())
    return String.fromCharCode(...bytes.subarray(0, 4)) === 'VP8X' && !!(bytes[8] & 2)
  }
  if (/\.png$/i.test(file.name)) {
    // APNG declares its animation before the first image data chunk.
    for (let offset = 8; offset + 8 <= file.size; ) {
      const header = new DataView(await file.slice(offset, offset + 8).arrayBuffer())
      const type = header.getUint32(4)
      if (type === 0x6163544c) return true // acTL
      if (type === 0x49444154) break // IDAT
      offset += header.getUint32(0) + 12
    }
  }
  return false
}

async function encodeImage(file: File) {
  if (await animated(file)) return file
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82))
    if (blob?.type !== 'image/webp' || !blob.size || (/\.webp$/i.test(file.name) && file.size <= blob.size)) return file
    return renamed(blob, file.name, 'webp')
  } finally {
    bitmap.close()
  }
}

async function encodeClip(file: File, video: boolean) {
  const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output } = await import('mediabunny')
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (video ? !track : !(await input.getPrimaryAudioTrack())) throw new Error('missing track')
    // A playable MP4 already within the upload limit needs no browser transcode.
    if (video && /\.mp4$/i.test(file.name) && file.size <= MAX_UPLOAD && track?.codec === 'avc') {
      const audio = await input.getPrimaryAudioTrack()
      if (!audio || audio.codec === 'aac') return file
    }
    const duration = await input.computeDuration()
    const budget = Math.floor((Math.min(file.size, MAX_UPLOAD) * 7) / duration)
    const bitrate = Math.max(100_000, Math.min(2_000_000, budget - 128_000))
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() })
    const conversion = await Conversion.init({
      input,
      output,
      video: video ? { codec: 'avc', bitrate } : { discard: true },
      audio: { codec: 'aac', bitrate: Math.max(32_000, Math.min(128_000, budget)) },
    })
    if (!conversion.isValid || conversion.discardedTracks.some(({ track }) => track.type === 'audio' || (video && track.type === 'video'))) throw new Error('unsupported codec')
    await conversion.execute()
    const bytes = output.target.buffer
    if (!bytes?.byteLength) throw new Error('empty output')
    if (/\.(mp4|m4a)$/i.test(file.name) && bytes.byteLength >= file.size) return file
    return renamed(new Blob([bytes], { type: video ? 'video/mp4' : 'audio/mp4' }), file.name, video ? 'mp4' : 'm4a')
  } finally {
    input.dispose()
  }
}

export async function encodeMedia(file: File) {
  const video = videoName(file.name)
  try {
    if (video || audioName(file.name)) file = await encodeClip(file, video)
    else if (imageName(file.name)) file = await encodeImage(file)
  } catch {
    if (video && !/\.mp4$/i.test(file.name)) throw new Error('Could not convert this video. Try exporting an H.264 MP4 under 50 MB.')
    else if (/\.wav$/i.test(file.name)) throw new Error('This browser could not convert the audio. Try an MP3 or M4A.')
  }
  if (file.size > MAX_UPLOAD) throw new Error('File must be under 50 MB after compression.')
  return file
}
