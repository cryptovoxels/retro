import { RoomEvent, Track, TrackEvent, type Room, type RemoteAudioTrack } from 'livekit-client'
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
