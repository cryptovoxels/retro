import { afterEach, expect, test, vi } from 'vitest'
import { applySkin, createEngine } from '../common/helpers/utils'

afterEach(() => vi.restoreAllMocks())

test('uploads the SVG skin without flipping it and ignores a late load after clearing', () => {
  const engine = new BABYLON.NullEngine()
  const material = new BABYLON.StandardMaterial('avatar', new BABYLON.Scene(engine))
  const image = new Image()
  const drawImage = vi.fn()
  vi.spyOn(window, 'Image').mockImplementation(function () {
    return image
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as any)
  const update = vi.spyOn(BABYLON.DynamicTexture.prototype, 'update').mockImplementation(() => {})
  try {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#22cc88"/></svg>'
    applySkin(material, svg)
    expect(decodeURIComponent(image.src)).toContain(svg)
    image.dispatchEvent(new Event('load'))
    expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 644, 641)
    expect(update).toHaveBeenCalledWith(false)
    applySkin(material, svg)
    applySkin(material, '')
    image.dispatchEvent(new Event('load'))
    expect(update).toHaveBeenCalledOnce()
    expect(material.diffuseTexture).toBeNull()
  } finally {
    engine.dispose()
  }
})

test('engine waits for WebGPU initialization', async () => {
  let ready!: () => void
  const initAsync = vi.fn(() => new Promise<void>((resolve) => (ready = resolve)))
  const engine = { initAsync }
  vi.spyOn(BABYLON, 'WebGPUEngine').mockImplementation(function () {
    return engine as any
  })
  const pending = createEngine({})
  expect(initAsync).toHaveBeenCalledOnce()
  ready()
  expect(await pending).toBe(engine)
})

test('a missing WebGPU adapter gets one retry on the same engine', async () => {
  const missing = 'Could not retrieve a WebGPU adapter (adapter is null or undefined).'
  const initAsync = vi.fn().mockRejectedValue(missing).mockRejectedValueOnce(missing).mockResolvedValueOnce(undefined)
  const engine = { initAsync }
  vi.spyOn(BABYLON, 'WebGPUEngine').mockImplementation(function () {
    return engine as any
  })
  await expect(createEngine({})).resolves.toBe(engine)
  expect(initAsync).toHaveBeenCalledTimes(2)
  await expect(createEngine({})).rejects.toBe(missing)
  expect(initAsync).toHaveBeenCalledTimes(4)
})

test('WebGPU failure never creates a fallback engine', async () => {
  vi.spyOn(BABYLON, 'WebGPUEngine').mockImplementation(function () {
    return { initAsync: () => Promise.reject(new Error('WebGPU unavailable')) } as any
  })
  const fallback = vi.spyOn(BABYLON, 'Engine')
  await expect(createEngine({})).rejects.toThrow('WebGPU unavailable')
  expect(fallback).not.toHaveBeenCalled()
})
