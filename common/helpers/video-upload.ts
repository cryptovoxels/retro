export const videoName = (name: string) => /\.(mov|mp4)$/i.test(name)
const limit = 50 * 1024 * 1024

export async function compressVideo(file: File): Promise<File> {
  const mp4 = /\.mp4$/i.test(file.name)
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  let audio: AudioContext | undefined
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  let frameId = 0
  try {
    const mimeType = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1'].find((type) => MediaRecorder.isTypeSupported(type))
    if (!mimeType) throw new Error()
    audio = new AudioContext()
    const sound = audio.createMediaStreamDestination()
    audio.createMediaElementSource(video).connect(sound)
    video.playsInline = true
    video.preload = 'auto'
    await Promise.race([
      new Promise<void>((_, reject) => {
        timer = setTimeout(reject, 15000)
      }),
      Promise.all([
        audio.resume(),
        new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve()
          video.onerror = reject
          video.src = url
        }),
      ]),
    ])
    clearTimeout(timer)
    if (!video.videoWidth || !Number.isFinite(video.duration) || video.duration <= 0) throw new Error()

    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight))
    canvas.width = Math.max(2, 2 * Math.round((video.videoWidth * scale) / 2))
    canvas.height = Math.max(2, 2 * Math.round((video.videoHeight * scale) / 2))
    const ctx = canvas.getContext('2d')!
    const draw = () => ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const frame = () => {
      draw()
      frameId = video.requestVideoFrameCallback(frame)
    }
    stream = canvas.captureStream(30)
    for (const track of sound.stream.getAudioTracks()) stream.addTrack(track)
    const bitrate = Math.min(2000000, (Math.min(file.size, limit) * 8 * 0.85) / video.duration - 96000)
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.max(100000, Math.floor(bitrate)), audioBitsPerSecond: 96000 })
    const chunks: Blob[] = []
    const encoded = await new Promise<Blob>((resolve, reject) => {
      let bytes = 0
      recorder!.ondataavailable = ({ data }) => {
        bytes += data.size
        if (bytes > limit) return reject()
        chunks.push(data)
      }
      recorder!.onstop = () => resolve(new Blob(chunks, { type: 'video/mp4' }))
      recorder!.onerror = reject
      video.onerror = reject
      video.onended = () => recorder!.stop()
      timer = setTimeout(reject, video.duration * 1500 + 15000)
      recorder!.start(1000)
      frame()
      video.play().catch(reject)
    })
    if (!encoded.size) throw new Error()
    if (mp4 && file.size <= encoded.size) return file
    return new File([encoded], file.name.replace(/\.[^.]+$/, '.mp4'), { type: 'video/mp4' })
  } catch {
    if (mp4 && file.size <= limit) return file
    throw new Error('Could not convert this video. Try exporting an H.264 MP4 under 50 MB.')
  } finally {
    clearTimeout(timer)
    if (frameId) video.cancelVideoFrameCallback(frameId)
    video.onerror = video.onended = video.onloadeddata = null
    if (recorder?.state === 'recording') recorder.stop()
    stream?.getTracks().forEach((track) => track.stop())
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
    if (audio) void audio.close()
  }
}
