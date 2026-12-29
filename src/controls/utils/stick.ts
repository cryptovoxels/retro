import type Avatar from '../../avatar'
import Arm from './arm'
import type { VoxData } from '../../../common/vox-import/vox-reader'
import { applyBuffers, VOX_SCALE } from '../../../common/vox-import/utils'
import { runCompute } from '../../mono-pool'

const parts = new Map<string, Promise<VoxData>>()

// The two ends are relative to the player. Only the owner's camera has a live screen.
export default class Stick {
  root: BABYLON.TransformNode
  head: BABYLON.TransformNode
  private pole: BABYLON.TransformNode
  private skeleton?: BABYLON.Skeleton
  private right?: Arm
  private left?: Arm
  private tip = BABYLON.Vector3.Zero()

  constructor(scene: BABYLON.Scene) {
    this.root = new BABYLON.TransformNode('womp-stick', scene)
    const reset = () => {
      this.right?.restore()
      this.left?.restore()
    }
    const observer = scene.onAfterRenderObservable.add(reset)
    this.root.onDisposeObservable.addOnce(() => {
      reset()
      scene.onAfterRenderObservable.remove(observer)
    })
    const mat = new BABYLON.StandardMaterial('womp-stick', scene)
    mat.specularColor.set(0, 0, 0)
    mat.freeze()
    const part = (name: string, width: number, height: number, depth: number, scale: number, base: number) => {
      const mount = new BABYLON.TransformNode('womp-' + name, scene)
      mount.parent = this.root
      const mesh = BABYLON.MeshBuilder.CreateBox(mount.name, { width, height, depth, faceColors: Array(6).fill(new BABYLON.Color4(0.16, 0.16, 0.26, 1)) }, scene)
      mesh.parent = mount
      mesh.material = mat
      mesh.isPickable = false
      if (!parts.has(name)) {
        const url = `${process.env.ASSET_PATH}/models/womp-${name}.vox`
        parts.set(
          name,
          runCompute((w) => w.loadVox({ url, flipX: false, megavox: true, timeoutMs: 5000 })),
        )
      }
      // Keep the simple shape while loading, or if the asset is unavailable.
      parts
        .get(name)!
        .then(({ positions, colors, indices }) => {
          if (mesh.isDisposed()) return
          mesh.geometry?.releaseForMesh(mesh, true)
          applyBuffers(mesh, scene.getEngine(), positions, colors, indices)
          mesh.scaling.set(scale, scale, name === 'pole' ? 0.5 : scale)
          mesh.position.y = -base * scale * VOX_SCALE
        })
        .catch(() => parts.delete(name))
      return mount
    }
    this.pole = part('pole', 0.025, 0.025, 1, 0.25, 5)
    part('grip', 0.06, 0.06, 0.24, 0.25, 18)
    this.head = part('phone', 0.38, 0.575, 0.036, 0.45, 39)
  }

  place(p: number[], origin: BABYLON.Vector3) {
    this.root.position.set(p[0], p[1], p[2]).addInPlace(origin)
    this.tip.set(p[3], p[4], p[5]).addInPlace(origin)
    this.root.lookAt(this.tip, 0, 0, p[6] ?? 0)
    const length = BABYLON.Vector3.Distance(this.root.position, this.tip)
    this.pole.scaling.z = length
    this.pole.position.z = length / 2
    this.head.position.set(0, 0.324, length)
  }

  poseArms(avatar: Avatar, p: number[], origin: BABYLON.Vector3) {
    if (!avatar.skeleton) return
    if (this.skeleton !== avatar.skeleton) {
      this.skeleton = avatar.skeleton
      this.right = Arm.find(this.skeleton, avatar.humanoid, 'right')
      this.left = Arm.find(this.skeleton, avatar.humanoid, 'left')
    }
    this.right?.reach(p, 0, origin, avatar.orientation.y)
    if (p.length === 10) this.left?.reach(p, 7, origin, avatar.orientation.y)
  }
}
