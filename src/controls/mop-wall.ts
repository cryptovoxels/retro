import type Parcel from '../parcel'

export function inkPlane(scene: BABYLON.Scene, size: number) {
  const texture = new BABYLON.DynamicTexture('mop-ink', size, scene, false)
  texture.hasAlpha = true
  texture.wrapU = texture.wrapV = BABYLON.Texture.CLAMP_ADDRESSMODE
  const mat = new BABYLON.StandardMaterial('mop-ink', scene)
  mat.disableLighting = true
  mat.opacityTexture = texture
  const plane = BABYLON.MeshBuilder.CreatePlane('mop-ink', { size: 1 }, scene)
  plane.isPickable = false
  plane.material = mat
  return { plane, texture }
}

// Two bits per pixel keep a whole preview under the grid's 8k message limit.
export function packInk(canvas: HTMLCanvasElement) {
  const rgba = canvas.getContext('2d')!.getImageData(0, 0, 128, 128).data
  const bytes = new Uint8Array(4096)
  for (let i = 0; i < 16384; i++) bytes[i >> 2] |= Math.round(rgba[i * 4 + 3] / 85) << ((i & 3) * 2)
  return btoa(String.fromCharCode(...bytes))
}

const walls = new Map<string, ReturnType<typeof inkPlane> & { timeout?: number }>()

export function watchMop(parcel: Parcel, { sender, ink, pose }: { sender: string; ink: string; pose: number[] }) {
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
  for (let i = 0; i < 16384; i++) image.data[i * 4 + 3] = ((bytes.charCodeAt(i >> 2) >> ((i & 3) * 2)) & 3) * 85
  ctx.putImageData(image, 0, 0)
  texture.update()
  wall.timeout = window.setTimeout(remove, 12000)
}
