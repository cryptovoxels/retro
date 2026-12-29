import type Feature from '../features/feature'
import type NftImage from '../features/nft-image'
import type Parcel from '../parcel'
import { bboxCompletelyWithin } from '../utils/helpers'
import type BuildTray from './build-tray'

type Pose = Pick<Feature['description'], 'position' | 'rotation' | 'scale'>
export type ArtEdit = { feature: Feature; saved: string; before?: Pose }

export function pickArt(parcel: Parcel, ray: BABYLON.Ray, distance: number) {
  let target: Feature | undefined
  for (const feature of parcel.featuresList) {
    if (feature.type !== 'image' && feature.type !== 'nft-image') continue
    const mesh = feature.mesh
    if (!(mesh instanceof BABYLON.AbstractMesh) || !mesh.isVisible || !mesh.visibility || !mesh.isEnabled()) continue
    const box = mesh.getBoundingInfo().boundingBox
    if (!ray.intersectsBoxMinMax(box.minimumWorld, box.maximumWorld, 0.01) || feature.createdByScripting || feature.groupId || feature.isAnimated) continue
    const hit = ray.intersectsMesh(mesh)
    if (hit.hit && hit.distance < distance) {
      distance = hit.distance
      target = feature
    }
  }
  return { target, distance }
}

export default class XRArt {
  private plane: BABYLON.Mesh
  private original?: BABYLON.AbstractMesh
  private frame?: BABYLON.Mesh
  private saved?: string
  private center = BABYLON.Vector3.Zero()
  private anchor = BABYLON.Vector3.Zero()
  private point = BABYLON.Vector3.Zero()
  private size = BABYLON.Vector3.Zero()
  private span = 0
  private locked = false
  distance = 2
  held = false
  valid = false

  constructor(
    private parcel: Parcel,
    private feature?: Feature,
    private selection?: BuildTray['selected'],
  ) {
    const scene = parcel.voxelMesh!.getScene()
    const plane = (this.plane = BABYLON.MeshBuilder.CreatePlane('build-art', { size: 1 }, scene))
    plane.isPickable = false
    if (feature) {
      this.saved = JSON.stringify(feature.description)
      this.original = feature.mesh as BABYLON.AbstractMesh
      plane.material = this.original.material
      this.original.isVisible = false
      const frame = (feature as NftImage).frame
      if (frame?.isVisible) {
        this.frame = frame
        frame.isVisible = false
      }
      this.center.copyFrom(feature.position).addInPlace(parcel.transform.position)
      plane.rotation.copyFrom(feature.rotation)
      plane.scaling.copyFrom(feature.scale)
      plane.scaling.z = 1
    } else if (selection) {
      const image = selection.image
      const mat = new BABYLON.StandardMaterial('build-art', scene)
      mat.disableLighting = true
      // The tray already decoded the image. Show it on the first frame.
      const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight))
      const width = Math.max(1, Math.round(image.naturalWidth * scale))
      const height = Math.max(1, Math.round(image.naturalHeight * scale))
      const preview = new BABYLON.DynamicTexture('build-art', { width, height }, scene, false)
      preview.getContext().drawImage(image, 0, 0, width, height)
      preview.update()
      mat.emissiveTexture = preview
      mat.backFaceCulling = false
      plane.material = mat
      const s = 1.5 / Math.max(image.naturalWidth, image.naturalHeight)
      plane.scaling.set(image.naturalWidth * s, image.naturalHeight * s, 1)
    }
  }

  grab(ray: BABYLON.Ray, distance: number) {
    this.held = this.locked = true
    this.distance = distance
    this.anchor.copyFrom(ray.direction).scaleInPlace(distance).addInPlace(ray.origin)
  }

  aim(ray: BABYLON.Ray, hit: BABYLON.PickingInfo, span: number) {
    const plane = this.plane
    if (this.held && span > 0) {
      if (!this.span) {
        this.size.copyFrom(plane.scaling)
        this.span = Math.max(0.08, span)
      }
      const length = Math.max(0.001, Math.abs(this.size.x), Math.abs(this.size.y))
      const ratio = Math.min(Math.max(12, length) / length, Math.max(Math.min(0.1, length) / length, span / this.span))
      plane.scaling.set(this.size.x * ratio, this.size.y * ratio, 1)
      this.grab(ray, this.distance)
    } else {
      this.span = 0
      this.point.copyFrom(ray.direction).scaleInPlace(this.distance).addInPlace(ray.origin)
      // Keep a tap or a two-handed resize from recentering art under the pointer.
      if (this.locked && BABYLON.Vector3.DistanceSquared(this.anchor, this.point) > 0.0025) this.locked = false
      if (!this.locked) {
        const normal = hit.getNormal(true, false)
        if (normal && hit.pickedPoint && hit.distance <= ray.length) {
          this.center.copyFrom(hit.pickedPoint)
          this.distance = hit.distance
          if (Math.abs(normal.y) > 0.5) this.center.y += (Math.sign(normal.y) * Math.abs(plane.scaling.y)) / 2
        } else this.center.copyFrom(this.point)
        const wall = normal && Math.abs(normal.y) < 0.5
        plane.rotation.set(0, wall ? Math.atan2(-normal.x, -normal.z) : Math.atan2(ray.direction.x, ray.direction.z), 0)
      }
    }
    plane.position.copyFrom(this.center)
    plane.translate(BABYLON.Axis.Z, -0.01, BABYLON.Space.LOCAL)
    plane.computeWorldMatrix(true)
    this.parcel.syncWorldBounds()
    this.valid = bboxCompletelyWithin(this.parcel.featureBounds, plane.getBoundingInfo().boundingBox)
    plane.visibility = this.valid ? 1 : 0.25
    return this.distance
  }

  async place(writable: () => boolean): Promise<ArtEdit | null | undefined> {
    const { feature, selection, parcel, plane } = this
    if (!this.valid || !writable()) return
    const pose: Pose = {
      position: this.center.subtract(parcel.transform.position).asArray() as [number, number, number],
      rotation: plane.rotation.asArray() as [number, number, number],
      scale: [plane.scaling.x, plane.scaling.y, feature?.scale.z ?? 0],
    }
    if (feature) {
      if (feature.disposed || JSON.stringify(feature.description) !== this.saved) return
      if (this.locked && plane.scaling.x === feature.scale.x && plane.scaling.y === feature.scale.y && this.center.equalsWithEpsilon(feature.position.add(parcel.transform.position))) return null
      const { position, rotation, scale } = feature.description
      feature.set(pose)
      return { feature, saved: JSON.stringify(feature.description), before: { position, rotation, scale } }
    }
    if (!selection || selection.nft.owner.toLowerCase() !== window.user?.wallet?.toLowerCase()) return
    const added = (await parcel.createFeature({ type: 'nft-image', blendMode: 'Multiply', stretch: true, url: selection.nft.permalink, ...pose })) as NftImage
    if (added.disposed) return
    if (!writable()) {
      parcel.destroyFeature(added)
      return
    }
    // Show the wallet thumbnail while the full image loads.
    if (!added.mesh) {
      const mat = plane.material as BABYLON.StandardMaterial
      added.renderImage(mat.emissiveTexture as BABYLON.Texture)
      mat.emissiveTexture = null
    }
    added.sendToServer()
    return { feature: added, saved: JSON.stringify(added.description) }
  }

  dispose() {
    if (this.original) this.original.isVisible = true
    if (this.frame) this.frame.isVisible = true
    this.plane.dispose(false, !!this.selection)
  }
}
