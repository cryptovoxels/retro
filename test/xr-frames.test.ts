import { expect, it, vi } from 'vitest'
import XRFrames from '../src/controls/xr-frames'

function headset(rate = 90, supported = [72, 90]) {
  const manager = {
    session: { visibilityState: 'visible' },
    currentTimestamp: 0,
    currentFrameRate: rate,
    supportedFrameRates: new Float32Array(supported),
    updateTargetFrameRate: vi.fn(async (_rate: number) => {}),
  }
  const frames = new XRFrames(manager as any)
  frames.tick()
  function run(fps: number, seconds: number) {
    for (let i = 0; i < fps * seconds; i++) {
      manager.currentTimestamp += 1000 / fps
      frames.tick()
      frames.tick()
    }
  }
  return { frames, manager, run }
}

it('keeps a steady refresh rate and ignores an isolated slowdown and a headset pause', () => {
  const { frames, manager, run } = headset()
  run(90, 5)
  expect(frames.label).toBe('90 fps / 90 Hz')
  run(45, 2)
  run(90, 4)
  manager.session.visibilityState = 'hidden'
  run(30, 5)
  manager.session.visibilityState = 'visible'
  manager.currentTimestamp += 2000
  run(90, 3)
  expect(frames.limited).toBe(false)
  expect(manager.updateTargetFrameRate).not.toHaveBeenCalled()
})

it('requests a supported 72 Hz once after sustained missed frames, even if the request fails', async () => {
  const { frames, manager, run } = headset()
  manager.updateTargetFrameRate.mockRejectedValue(new Error('unavailable'))
  run(60, 3)
  expect(manager.updateTargetFrameRate).not.toHaveBeenCalled()
  run(60, 8)
  await Promise.resolve()
  expect(frames.limited).toBe(true)
  expect(manager.updateTargetFrameRate).toHaveBeenCalledExactlyOnceWith(72)
  expect(frames.label).toBe('60 fps / 90 Hz')
})

it.each([72, 90])('reduces background work without requesting an unavailable or redundant rate at %i Hz', (rate) => {
  const { frames, manager, run } = headset(rate, [rate])
  run(45, 6)
  expect(frames.limited).toBe(true)
  expect(manager.updateTargetFrameRate).not.toHaveBeenCalled()
})
