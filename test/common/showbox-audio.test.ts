import { EngineEvent, RoomEvent } from 'livekit-client'
import { describe, expect, it, vi } from 'vitest'
import { showboxGuestPlayCoordsFromRecord } from '../../common/helpers/parcel-helper'
import { attachAudio, captureError, detachAudio, gainSlider, micAction, pauseAudio, setMic } from '../../common/helpers/showbox-audio-constraints'
import { showboxRoom } from '../../common/helpers/showbox-broadcast-health'

function audioTrack(enabled = true) {
  return { kind: 'audio', isMuted: !enabled, mediaStreamTrack: { enabled, readyState: 'live' } }
}

function publisher(): any {
  return { ...audioTrack(), on: vi.fn(), off: vi.fn(), sender: { replaceTrack: vi.fn() } }
}

describe('Showbox audio', () => {
  it('leaves capture untouched at 0 dB and hides missing screen sound', () => {
    const screen = publisher()
    const gain = gainSlider('screen')
    const slider = gain.el.querySelector('input')!
    gain.sync(undefined, false)
    expect(gain.el.style.display).toBe('none')
    gain.sync(screen, false)
    expect(slider.value).toBe('0')
    expect(slider.disabled).toBe(false)
    gain.sync(screen, true)
    expect(slider.disabled).toBe(true)
    screen.mediaStreamTrack.readyState = 'ended'
    gain.sync(screen, false)
    expect(gain.el.style.display).toBe('none')
    expect(screen.sender.replaceTrack).not.toHaveBeenCalled()
    gain.stop()
  })

  it('keeps the original mic live when Web Audio is unavailable', () => {
    const mic = publisher()
    const gain = gainSlider('mic')
    gain.sync(mic, false)
    const slider = gain.el.querySelector('input')!
    vi.stubGlobal('AudioContext', undefined)
    try {
      slider.value = '6'
      slider.dispatchEvent(new Event('input'))
      expect(gain.el.textContent).toBe('mic gain unavailable')
      expect(mic.sender.replaceTrack).not.toHaveBeenCalled()
      expect(mic.mediaStreamTrack.enabled).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps subscriber SCTP stable when adding media and replacing transports', async () => {
    const room = showboxRoom()
    const engine = room.engine as any
    const data = 'a=sctp-port:5000\r\na=max-message-size:65535\r\n'
    const initial = { type: 'offer', sdp: 'a=sctp-init:optional\r\n' + data }
    const media = { type: 'offer', sdp: data + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' }
    const publisher = { setRemoteDescription: vi.fn() }
    for (const reconnect of [false, true]) {
      const apply = vi.fn()
      const subscriber = { setRemoteDescription: apply }
      engine.pcManager = { publisher, subscriber }
      if (reconnect) engine.emit(EngineEvent.TransportsCreated, publisher, subscriber)
      else room.emit(RoomEvent.SignalConnected)
      await subscriber.setRemoteDescription(initial)
      await subscriber.setRemoteDescription(media)
      expect(apply.mock.calls[0][0]).toEqual({ type: 'offer', sdp: data })
      expect(apply.mock.calls[1][0]).toBe(media)
    }
    expect(initial.sdp).toContain('a=sctp-init:')
    expect(publisher.setRemoteDescription).not.toHaveBeenCalled()
  })

  it('lands a guest inside the audio room when the screen overhangs the street', () => {
    const parcel = { x1: 100, x2: 112, z1: 200, z2: 210, y1: 0 }
    const screen = { position: [-7.76, 2.81, 0.33], rotation: [0, -Math.PI / 2, 0], guestMode: 'cohost' }
    expect(showboxGuestPlayCoordsFromRecord(parcel, screen)).toBe('W@101E,206.5N')
  })

  it('cuts the local microphone even when the room and track both reject mute', async () => {
    const mic = { ...audioTrack(), mute: vi.fn().mockRejectedValue(new Error()) }
    const room: any = { localParticipant: { getTrack: () => ({ track: mic }), setMicrophoneEnabled: vi.fn().mockRejectedValue(new Error()) } }
    const muted = setMic(room, false, {})
    expect(mic.mediaStreamTrack.enabled).toBe(false)
    expect(await muted).toBe(true)
    expect(micAction(room)).toBe('unmute mic')
    expect(await setMic(room, true, {})).toBe(false)
    expect(micAction(room)).toBe('unmute mic')
    mic.mediaStreamTrack.readyState = 'ended'
    expect(micAction(room)).toBe('reconnect mic')
  })

  it('pauses all audio and leaves existing and moderator mutes alone on resume', () => {
    const mic = audioTrack()
    const screen = audioTrack()
    const muted = audioTrack(false)
    const camera = { ...audioTrack(), kind: 'video' }
    const tracks = [mic, screen, muted, camera]
    const paused = new Set<MediaStreamTrack>()
    pauseAudio(tracks, paused, true)
    expect(tracks.map((t) => t.mediaStreamTrack.enabled)).toEqual([false, false, false, true])
    mic.isMuted = true
    pauseAudio(tracks, paused, false)
    expect(tracks.map((t) => t.mediaStreamTrack.enabled)).toEqual([false, true, false, true])
  })

  it('keeps a separate player per track and removes only the one that left', () => {
    const players = new Map()
    const create = () => ({ attach: () => Object.assign(document.createElement('audio'), { pause: vi.fn() }), detach: vi.fn() })
    const mic: any = create()
    const screen: any = create()
    attachAudio(players, mic)
    attachAudio(players, screen)
    attachAudio(players, mic)
    expect(players.size).toBe(2)
    detachAudio(players, screen)
    expect(players.has(mic)).toBe(true)
    expect(screen.detach).toHaveBeenCalledOnce()
    detachAudio(players, mic)
    expect(players.size).toBe(0)
  })

  it('does not blame the camera when only the mic was denied', () => {
    expect(captureError(new DOMException('Microphone denied', 'NotAllowedError'))).toMatch(/^microphone blocked/)
  })
})
