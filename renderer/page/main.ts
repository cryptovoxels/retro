// ABOUTME: Playwright page entry for wearable and avatar previews.

import { createThumbScene, renderVoxThumb, renderVrmThumb } from '../../common/renderable/vox-thumb'
import type { RenderedImage, ThumbScene } from '../../common/renderable/types'
import { GIFEncoder, applyPalette, quantize } from 'gifenc'

let ctx: ThumbScene | null = null

function b64ToBuf(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}

function bufToB64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[])
  }
  return btoa(s)
}

async function thumbScene(size: number): Promise<ThumbScene> {
  if (!(globalThis as any).BABYLON) throw new Error('BABYLON missing')
  if (!ctx) {
    const canvas = document.getElementById('c') as HTMLCanvasElement | null
    if (!canvas) throw new Error('no canvas')
    canvas.width = size
    canvas.height = size
    // The renderer runs Chromium with --disable-gpu. SwiftShader provides WebGL but no WebGPU adapter.
    ctx = await createThumbScene(canvas, new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true }))
  }
  return ctx
}

function spin({ scene, camera, canvas }: ThumbScene): RenderedImage {
  const { width, height } = canvas
  const pixels = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
  const gif = GIFEncoder()
  const start = camera.alpha
  const frames = 40
  for (let i = 0; i < frames; i++) {
    if (i) {
      camera.alpha = start + (i * 2 * Math.PI) / frames
      scene.render()
    }
    pixels.drawImage(canvas, 0, 0)
    const rgba = pixels.getImageData(0, 0, width, height).data
    const palette = quantize(rgba, 256)
    gif.writeFrame(applyPalette(rgba, palette), width, height, { palette, delay: 80, repeat: 0 })
  }
  gif.finish()
  return { bytes: gif.bytes().buffer, contentType: 'image/gif' }
}

async function render(bytesB64: string, background: string, size = 512, type: RenderedImage['contentType'] = 'image/webp'): Promise<string> {
  const out = await renderVoxThumb(
    await thumbScene(size),
    {
      kind: 'vox',
      bytes: b64ToBuf(bytesB64),
      background,
      size,
    },
    type === 'image/gif' ? spin : type,
  )
  return bufToB64(out.bytes)
}

;(window as any).renderVoxThumb = render
;(window as any).renderVrmThumb = async (url: string, background: string, size = 512) => bufToB64((await renderVrmThumb(await thumbScene(size), url, background, size)).bytes)
;(window as any).__renderReady = true
