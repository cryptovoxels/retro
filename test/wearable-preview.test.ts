import { expect, it, vi } from 'vitest'
import { setupScene } from '../web/src/costumer/utils'
import { WearableViewer } from '../web/src/wearable-viewer'

vi.mock('../web/src/state', () => ({ app: {} }))
vi.mock('../web/src/components/panel', () => ({ PanelType: {} }))
vi.mock('../common/helpers/utils', () => ({ createEngine: () => new BABYLON.NullEngine() }))
vi.mock('../common/vox-import/sync-vox-import', () => ({
  default: async (_: string, scene: BABYLON.Scene) => {
    const mesh = BABYLON.MeshBuilder.CreateBox('pendant', { width: 2, height: 1, depth: 0.1 }, scene)
    mesh.position.set(1, 2, 0)
    mesh.bakeCurrentTransformIntoVertices()
    return mesh
  },
}))

it('faces the front of each rig under neutral lighting', () => {
  const engine = new BABYLON.NullEngine()
  try {
    for (const mode of ['studio', () => {}] as const) {
      const canvas = document.createElement('canvas')
      canvas.style.setProperty('--hover', '#eeeeee')
      const scene = setupScene(canvas, engine, mode)
      const camera = scene.activeCamera as BABYLON.ArcRotateCamera
      expect(camera.alpha).toBe(mode === 'studio' ? Math.PI / 2 : -Math.PI / 2)
      for (const light of scene.lights) expect(light.diffuse.asArray()).toEqual([1, 1, 1])
    }
  } finally {
    engine.dispose()
  }
})

it('centers the collectible on a narrow canvas and stays still until the user turns it', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const canvas = document.createElement('canvas')
  Object.defineProperties(canvas, { clientWidth: { value: 250 }, clientHeight: { value: 500 } })
  const viewer = new WearableViewer(canvas)
  try {
    await viewer.loadURL('pendant')
    const scene = BABYLON.EngineStore.LastCreatedScene!
    const camera = scene.activeCamera as BABYLON.ArcRotateCamera
    expect(scene.meshes).toHaveLength(1)
    expect(camera.target.asArray()).toEqual([-1, 2, 0])
    expect(camera.useAutoRotationBehavior).toBeFalsy()
    expect(camera.radius * Math.tan(camera.fov / 2) * 0.5).toBeGreaterThan(1)
    camera.alpha += 1
    await viewer.loadURL('next')
    expect(camera.alpha).toBeCloseTo(Math.PI / 2)
    expect(scene.meshes).toHaveLength(1)
  } finally {
    viewer.dispose()
    vi.unstubAllGlobals()
  }
})
