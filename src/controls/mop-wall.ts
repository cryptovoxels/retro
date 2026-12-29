import type Parcel from '../parcel'

const cream = [232, 228, 215]
export const paint = 'rgb(' + cream.join(',') + ')'

export function inkPlane(scene: BABYLON.Scene, size: number) {
  const texture = new BABYLON.DynamicTexture('mop-ink', size, scene, false)
  texture.hasAlpha = true
  texture.wrapU = texture.wrapV = BABYLON.Texture.CLAMP_ADDRESSMODE
  const mat = new BABYLON.StandardMaterial('mop-ink', scene)
  mat.disableLighting = true
  mat.zOffset = -5
  mat.emissiveTexture = texture
  mat.opacityTexture = texture
  const plane = BABYLON.MeshBuilder.CreatePlane('mop-ink', { size: 1 }, scene)
  plane.isPickable = false
  plane.material = mat
  return { plane, texture }
}

// Two bits per pixel keep a whole preview under the grid's 8k message limit.
export function packInk(canvas: HTMLCanvasElement, buff = false) {
  const rgba = canvas.getContext('2d')!.getImageData(0, 0, 128, 128).data
  const bytes = new Uint8Array(4096)
  // Keep thin drips visible when a whole wall is reduced to 128px.
  for (let i = 0; i < 16384; i++) {
    const alpha = rgba[i * 4 + 3]
    const value = buff ? (alpha < 12 ? 0 : rgba[i * 4] < 140 ? 3 : alpha < 224 ? 1 : 2) : Math.round(3 * Math.sqrt(alpha / 255))
    bytes[i >> 2] |= value << ((i & 3) * 2)
  }
  return btoa(String.fromCharCode(...bytes))
}

const walls = new Map<string, ReturnType<typeof inkPlane> & { timeout?: number }>()

export function watchMop(parcel: Parcel, { sender, ink, pose, buff }: { sender: string; ink: string; pose: number[]; buff?: boolean }) {
  const key = parcel.id + '/' + sender
  let wall = walls.get(key)
  window.clearTimeout(wall?.timeout)
  const remove = () => {
    wall?.plane.dispose(false, true)
    walls.delete(key)
  }
  if (!ink || !parcel.featuresActive || !parcel.featureBounds.intersectsPoint(BABYLON.Vector3.FromArray(pose).addInPlace(parcel.transform.position))) return remove()
  if (!wall || wall.plane.isDisposed()) {
    wall = inkPlane(parcel.scene, 128)
    wall.plane.parent = parcel.transform
    walls.set(key, wall)
  }
  const { plane, texture } = wall
  plane.position.set(pose[0], pose[1], pose[2])
  plane.rotation.y = pose[3]
  plane.scaling.set(pose[4], pose[5], 1)
  const bytes = atob(ink)
  const ctx = texture.getContext() as CanvasRenderingContext2D
  const image = ctx.createImageData(128, 128)
  for (let i = 0; i < 16384; i++) {
    const value = (bytes.charCodeAt(i >> 2) >> ((i & 3) * 2)) & 3
    if (buff && (value === 1 || value === 2)) {
      image.data.set(cream, i * 4)
      image.data[i * 4 + 3] = value === 1 ? 200 : 250
    } else image.data[i * 4 + 3] = value * 85
  }
  ctx.putImageData(image, 0, 0)
  texture.update()
  wall.timeout = window.setTimeout(remove, 12000)
}
