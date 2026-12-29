import { defaultColors } from '../../../common/content/blocks'

// The two ends are relative to the player. Only the owner's camera has a live screen.
export default class Stick {
  root: BABYLON.TransformNode
  head: BABYLON.Mesh
  private pole: BABYLON.Mesh
  private tip = BABYLON.Vector3.Zero()

  constructor(scene: BABYLON.Scene) {
    this.root = new BABYLON.TransformNode('womp-stick', scene)
    const mat = new BABYLON.StandardMaterial('womp-stick', scene)
    mat.freeze()
    const box = (width: number, height: number, depth: number, color: number) => {
      const faceColors = Array(6).fill(BABYLON.Color4.FromHexString(defaultColors[color] + 'ff'))
      const mesh = BABYLON.MeshBuilder.CreateBox('womp-stick', { width, height, depth, faceColors }, scene)
      mesh.parent = this.root
      mesh.material = mat
      mesh.isPickable = false
      return mesh
    }
    this.pole = box(0.025, 0.025, 1, 1)
    box(0.05, 0.05, 0.22, 5).position.z = 0.04
    this.head = box(0.4, 0.4, 0.07, 2)
    const shutter = box(0.075, 0.025, 0.045, 3)
    shutter.parent = this.head
    shutter.position.set(0.12, 0.21, 0)
    const stripe = box(0.41, 0.03, 0.075, 5)
    stripe.parent = this.head
    stripe.position.y = -0.194
    const lens = box(0.16, 0.16, 0.04, 5)
    lens.parent = this.head
    lens.position.z = 0.05
    const glass = box(0.11, 0.11, 0.02, 2)
    glass.parent = this.head
    glass.position.z = 0.08
  }

  place(p: number[], origin: BABYLON.Vector3) {
    this.root.position.set(p[0], p[1], p[2]).addInPlace(origin)
    this.tip.set(p[3], p[4], p[5]).addInPlace(origin)
    this.root.lookAt(this.tip)
    const length = BABYLON.Vector3.Distance(this.root.position, this.tip)
    this.pole.scaling.z = length
    this.pole.position.z = length / 2
    this.head.position.set(0, 0.18, length)
  }
}
