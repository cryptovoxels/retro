import { RoomEvent, Track, TrackEvent, type LocalTrack, type Room, type RemoteAudioTrack } from 'livekit-client'
import { isIOS } from './detector'

export type ShowboxAudioMode = 'voice' | 'presenter' | 'loud' | 'headphones' | 'external'

export const SHOWBOX_ROOM_OPTIONS: { value: ShowboxAudioMode; label: string; hint: string }[] = [
  { value: 'voice', label: 'quiet — just talking', hint: 'home, office, or gallery. start here.' },
  { value: 'presenter', label: 'speakers on — I talk too', hint: 'PA or monitors on, but you talk between songs.' },
  { value: 'headphones', label: 'headset — quiet spot', hint: 'earbuds or gaming mic. no speaker bleed.' },
  { value: 'loud', label: 'party — music or crowd', hint: 'the room sound is the show. not for talking much.' },
  { value: 'external', label: 'OBS or mixer', hint: 'audio already mixed elsewhere. not this mic.' },
]

export function showboxRoomHint(mode: ShowboxAudioMode): string {
  return SHOWBOX_ROOM_OPTIONS.find((o) => o.value === mode)?.hint ?? ''
}

export function showboxAudioConstraints(mode: ShowboxAudioMode, deviceId?: string): Record<string, any> {
  const c: Record<string, any> = {}
  if (deviceId) c.deviceId = { exact: deviceId }
  if (mode === 'voice') {
    // iOS Safari crackles when the mic opens at a rate that doesn't match the hardware
    // (WebKit #154538/#221334). Pin native 48k/mono so the pipeline doesn't resample, but
    // KEEP echo cancellation - phones are held FaceTime-style on speaker, so AEC must stay on.
    // Desktop is unaffected, so leave its voice mode on browser defaults.
    if (isIOS()) {
      c.echoCancellation = true
      c.noiseSuppression = true
      c.autoGainControl = true
      c.channelCount = 1
      c.sampleRate = 48000
    }
    return c
  }
  // presenter: PA/speakers on but you still talk - no echo cancel, auto-level voice when music drops
  if (mode === 'presenter' || mode === 'headphones') {
    c.echoCancellation = false
    c.noiseSuppression = true
    c.autoGainControl = true
    c.channelCount = 1
    c.sampleRate = 48000
    return c
  }
  c.echoCancellation = false
  c.noiseSuppression = false
  c.autoGainControl = false
  c.voiceIsolation = false
  c.channelCount = 2
  c.sampleRate = 48000
  return c
}

export function captureError(e: any) {
  // A combined getUserMedia request often reports only "Permission denied".
  const device = /microphone|audio/i.test(e?.message) ? 'microphone' : 'camera or microphone'
  switch (e?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return device + ' blocked - allow access in your browser, then go live again.'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return device + ' unavailable - check your devices and try again.'
    case 'NotReadableError':
    case 'AbortError':
      return device + ' busy - close other apps and try again.'
    default:
      return 'could not start your camera or microphone - check browser permissions and try again.'
  }
}

export function micTrack(room: Room) {
  return room.localParticipant.getTrack(Track.Source.Microphone)?.track
}

export function micLive(room: Room) {
  const mic = micTrack(room)
  return !!mic && !mic.isMuted && mic.mediaStreamTrack.enabled && mic.mediaStreamTrack.readyState === 'live'
}

export function micAction(room: Room, screen = false) {
  const mic = micTrack(room)
  if (!mic || mic.mediaStreamTrack.readyState === 'ended') return !mic && screen ? 'turn on mic' : 'reconnect mic'
  if (micLive(room)) return 'mute mic'
  return screen ? 'turn on mic' : 'unmute mic'
}

export function watchMic(room: Room, sync: () => void) {
  let current: ReturnType<typeof micTrack>
  const refresh = () => {
    const mic = micTrack(room)
    if (current !== mic) {
      for (const event of [TrackEvent.Muted, TrackEvent.Unmuted, TrackEvent.Ended, TrackEvent.Restarted] as const) {
        current?.off(event, sync)
        mic?.on(event, sync)
      }
      current = mic
    }
    sync()
  }
  room.on(RoomEvent.LocalTrackPublished, refresh).on(RoomEvent.LocalTrackUnpublished, refresh)
  return refresh
}

export async function setMic(room: Room, on: boolean, options: Record<string, any>) {
  const mic = micTrack(room)
  // Cut the local signal immediately, even if the room rejects or stalls.
  if (!on && mic) mic.mediaStreamTrack.enabled = false
  try {
    await room.localParticipant.setMicrophoneEnabled(on, mic ? undefined : options)
  } catch {
    if (!on && mic) await mic.mute().catch(() => {})
  }
  return micLive(room) === on
}

// Only restore tracks we silenced. A moderator mute during a break must stick.
export function pauseAudio(tracks: any[], paused: Set<MediaStreamTrack>, standby: boolean) {
  for (const track of tracks) {
    if (track.kind !== Track.Kind.Audio) continue
    const media = track.mediaStreamTrack
    if (standby && media.enabled) {
      paused.add(media)
      media.enabled = false
    } else if (!standby && paused.has(media) && !track.isMuted) {
      media.enabled = true
    }
  }
  if (!standby) paused.clear()
}

export function gainSlider(name: 'mic' | 'screen', meter?: (track: MediaStreamTrack) => void) {
  const el = document.createElement('div')
  const label = document.createElement('span')
  const slider = document.createElement('input')
  const reset = document.createElement('button')
  label.textContent = name + ' gain'
  slider.type = 'range'
  slider.min = '-12'
  slider.max = '12'
  slider.value = '0'
  slider.setAttribute('aria-label', label.textContent)
  reset.type = 'button'
  reset.title = 'reset ' + name + ' gain'
  reset.textContent = '0 dB'
  reset.style.width = '9ch'
  Object.assign(el.style, { alignItems: 'center', gap: '0.5rem' })
  Object.assign(slider.style, { flex: '1', minWidth: '0' })
  el.append(label, slider, reset)

  let track: LocalTrack | undefined
  let ctx: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let gain: GainNode | undefined
  let output: MediaStreamTrack | undefined

  // Keep LiveKit's capture track intact for mute, standby and device changes.
  const connect = async () => {
    const sender = track?.sender
    if (!sender || !track || track.isUpstreamPaused || (!gain && !slider.valueAsNumber)) return
    const media = track.mediaStreamTrack
    try {
      if (!ctx || !gain) {
        ctx = new AudioContext()
        gain = ctx.createGain()
        const dest = ctx.createMediaStreamDestination()
        dest.channelCount = media.getSettings().channelCount === 1 ? 1 : 2
        gain.connect(dest)
        output = dest.stream.getAudioTracks()[0]
      }
      if (source?.mediaStream.getAudioTracks()[0] !== media) {
        source?.disconnect()
        source = ctx.createMediaStreamSource(new MediaStream([media]))
        source.connect(gain)
      }
      gain.gain.setTargetAtTime(10 ** (slider.valueAsNumber / 20), ctx.currentTime, 0.01)
      if (ctx.state === 'suspended') await ctx.resume()
      if (!output || track?.sender !== sender || track.isUpstreamPaused || media !== track.mediaStreamTrack) return
      if (sender.track !== output) await sender.replaceTrack(output)
      if (output) meter?.(output)
    } catch {
      if (track?.sender !== sender || media !== track.mediaStreamTrack) return
      if (output && sender.track === output) await sender.replaceTrack(media).catch(() => {})
      stop()
      el.textContent = name + ' gain unavailable'
    }
  }
  // LiveKit restores the raw track just after emitting UpstreamResumed.
  const resume = () => setTimeout(connect, 0)
  const sync = (next: LocalTrack | undefined, paused: boolean) => {
    if (track !== next) {
      track?.off(TrackEvent.UpstreamResumed, resume)
      track = next
      track?.on(TrackEvent.UpstreamResumed, resume)
    }
    const live = track?.mediaStreamTrack.readyState === 'live'
    el.style.display = live ? 'flex' : 'none'
    slider.disabled = reset.disabled = paused || !live || !!track?.isMuted || !track?.mediaStreamTrack.enabled
    if (live && gain && track?.sender?.track !== output) void connect()
  }
  const stop = () => {
    track?.off(TrackEvent.UpstreamResumed, resume)
    track = undefined
    source?.disconnect()
    output?.stop()
    void ctx?.close().catch(() => {})
    ctx = source = gain = output = undefined
  }
  const adjust = () => {
    reset.textContent = (slider.valueAsNumber > 0 ? '+' : '') + slider.value + ' dB'
    slider.setAttribute('aria-valuetext', reset.textContent)
    void connect()
  }
  slider.oninput = adjust
  reset.onclick = () => {
    slider.value = '0'
    adjust()
  }
  return {
    el,
    sync,
    stop,
    get output() {
      return output
    },
  }
}

export type AudioPlayers = Map<RemoteAudioTrack, HTMLAudioElement>

export function attachAudio(players: AudioPlayers, track: RemoteAudioTrack) {
  if (players.has(track)) return
  const el = track.attach() as HTMLAudioElement
  el.hidden = true
  document.body.appendChild(el)
  players.set(track, el)
  return el
}

export function detachAudio(players: AudioPlayers, track: RemoteAudioTrack) {
  const el = players.get(track)
  if (!el) return
  players.delete(track)
  track.detach(el)
  el.pause()
  el.srcObject = null
  el.remove()
}
