import { expect, it, vi } from 'vitest'
import XRFrames from '../src/controls/xr-frames'
import MainLoop from '../src/main-loop'

function stereo() {
  const engine = new BABYLON.NullEngine()
  const scene = new BABYLON.Scene(engine)
  const head = new BABYLON.WebXRCamera('head', scene, new BABYLON.WebXRSessionManager(scene))
  ;(head as any)._updateNumberOfRigCameras(2)
  scene.activeCamera = head
  const loop = new MainLoop(engine, {} as any)
  loop.setScene(scene)
  const start = vi.spyOn(engine, 'runRenderLoop').mockImplementation(() => {})
  const log = vi.spyOn(loop as any, 'logFrameError').mockImplementation(() => {})
  loop.start()
  return { engine, scene, head, log, frame: start.mock.calls[0][0] }
}

it('skips untracked frames on re-entry and resumes both eyes when the pose returns', () => {
  const { engine, scene, head, frame } = stereo()
  const rendered: number[] = []
  scene.onAfterCameraRenderObservable.add((camera) => rendered.push(head.rigCameras.indexOf(camera)))
  const tracking = vi.spyOn(head, 'trackingState', 'get')
  frame()
  expect(rendered).toEqual([])
  tracking.mockReturnValue(BABYLON.WebXRTrackingState.TRACKING)
  frame()
  tracking.mockReturnValue(BABYLON.WebXRTrackingState.NOT_TRACKING)
  frame()
  expect(rendered).toEqual([0, 1])
  tracking.mockReturnValue(BABYLON.WebXRTrackingState.TRACKING_LOST)
  frame()
  expect(rendered).toEqual([0, 1, 0, 1])
  engine.dispose()
})

it.each([0, 1])('renders both eyes again after an error in eye %i', (eye) => {
  const { engine, scene, head, log, frame } = stereo()
  vi.spyOn(head, 'trackingState', 'get').mockReturnValue(BABYLON.WebXRTrackingState.TRACKING)
  const failure = scene.onBeforeCameraRenderObservable.add((camera) => {
    if (camera === head.rigCameras[eye]) throw new Error('interrupted eye')
  })
  frame()
  scene.onBeforeCameraRenderObservable.remove(failure)
  const rendered: number[] = []
  scene.onAfterCameraRenderObservable.add((camera) => rendered.push(head.rigCameras.indexOf(camera)))
  frame()
  engine.dispose()
  expect(log).toHaveBeenCalledOnce()
  expect(rendered).toEqual([0, 1])
})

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
