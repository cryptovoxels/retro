import { createEngine, renderFrame } from '../helpers/utils'
// ABOUTME: Shared Babylon vox -> webp thumb render. Used by browser worker and Playwright page.

import { loadVox } from '../../src/monoworker/vox'
import { applyBuffers } from '../vox-import/utils'
import type { Renderable, RenderedImage, ThumbScene } from './types'

function parseBg(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return new BABYLON.Color4(1, 0, 0.667, 1)
  const n = parseInt(m[1], 16)
  return new BABYLON.Color4(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1)
}

function zoomCamera(cam: BABYLON.ArcRotateCamera, scn: BABYLON.Scene, padding = 1.5) {
  const extents = scn.getWorldExtends()
  const bounds = new BABYLON.BoundingBox(extents.min, extents.max)
  // Setting the target recalculates the angles from the last thumbnail.
  cam.target = bounds.center.clone()
  cam.alpha = Math.PI / 4
  cam.beta = Math.acos(1 / Math.sqrt(3))
  cam.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA
  const orthoSize = bounds.extendSize.length() * padding
  cam.orthoLeft = -orthoSize
  cam.orthoRight = orthoSize
  cam.orthoTop = orthoSize
  cam.orthoBottom = -orthoSize
  cam.radius = orthoSize * 6
}

async function blobFromCanvas(canvas: OffscreenCanvas | HTMLCanvasElement, type: RenderedImage['contentType'] = 'image/webp'): Promise<ArrayBuffer> {
  if ('convertToBlob' in canvas && typeof (canvas as OffscreenCanvas).convertToBlob === 'function') {
    const blob = await (canvas as OffscreenCanvas).convertToBlob({ type, quality: 0.9 })
    return blob.arrayBuffer()
  }
  const el = canvas as HTMLCanvasElement
  const blob = await new Promise<Blob>((resolve, reject) => {
    el.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), type, 0.9)
  })
  return blob.arrayBuffer()
}

async function meshFromBuffer(scene: BABYLON.Scene, buf: ArrayBuffer): Promise<BABYLON.Mesh> {
  const data = await loadVox({
    buffer: buf.slice(0),
    flipX: true,
    megavox: false,
    timeoutMs: 10000,
  })
  if (!data?.positions) throw new Error('vox parse failed')

  const mesh = new BABYLON.Mesh('thumb', scene)
  applyBuffers(mesh, scene.getEngine(), data.positions, data.colors, data.indices)

  const mat = new BABYLON.StandardMaterial('thumb', scene)
  mat.specularColor.set(0, 0, 0)
  mat.disableLighting = true
  mat.emissiveColor.set(1, 1, 1)
  mesh.material = mat
  return mesh
}

export async function createThumbScene(canvas: OffscreenCanvas | HTMLCanvasElement, engine?: BABYLON.Engine): Promise<ThumbScene> {
  engine ??= await createEngine(canvas)
  const scene = new BABYLON.Scene(engine)
  scene.clearColor = new BABYLON.Color4(1, 0, 0.667, 1)
  const camera = new BABYLON.ArcRotateCamera('thumb', Math.PI / 4, Math.acos(1 / Math.sqrt(3)), 8, BABYLON.Vector3.Zero(), scene)
  camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA
  camera.useAutoRotationBehavior = false
  camera.minZ = 0.01
  const hemi = new BABYLON.HemisphericLight('hemi', new BABYLON.Vector3(0, 1, 0), scene)
  hemi.intensity = 1
  const sun = new BABYLON.DirectionalLight('sun', new BABYLON.Vector3(-1, -1, 1), scene)
  sun.intensity = 1.2
  scene.ambientColor = new BABYLON.Color3(1, 1, 1)
  return { engine, scene, camera, canvas }
}

export async function renderVoxThumb(ctx: ThumbScene, renderable: Renderable, output: 'image/webp' | 'image/png' | ((ctx: ThumbScene) => RenderedImage) = 'image/webp'): Promise<RenderedImage> {
  const { scene, camera, canvas, engine } = ctx
  if (renderable.size > 0) {
    engine.setSize(renderable.size, renderable.size)
  }
  scene.clearColor = parseBg(renderable.background)
  let mesh: BABYLON.Mesh | undefined
  try {
    mesh = await meshFromBuffer(scene, renderable.bytes)
    zoomCamera(camera, scene, 1.05)
    await renderFrame(scene)
    if (typeof output === 'function') return output(ctx)
    const bytes = await blobFromCanvas(canvas, output)
    return { bytes, contentType: output }
  } finally {
    mesh?.dispose(false, true)
  }
}

/** VRM (glb) url -> webp, front 3/4 view. */
export async function renderVrmThumb(ctx: ThumbScene, url: string, background: string, size: number): Promise<RenderedImage> {
  const { scene, camera, canvas, engine } = ctx
  if (size > 0) engine.setSize(size, size)
  scene.clearColor = parseBg(background)
  const slash = url.lastIndexOf('/')
  const container = await BABYLON.SceneLoader.LoadAssetContainerAsync(url.slice(0, slash + 1), url.slice(slash + 1), scene, null, '.glb')
  try {
    container.addAllToScene()
    zoomCamera(camera, scene)
    // glTF root flips z so VRMs face +Z; camera sits in front, a little to the side
    camera.alpha = Math.PI / 2 - 0.4
    camera.beta = Math.PI / 2.2
    await renderFrame(scene)
    const bytes = await blobFromCanvas(canvas)
    return { bytes, contentType: 'image/webp' }
  } finally {
    container.dispose()
  }
}
