// Solve in world space so mirrored glTF roots and different avatar scales work.
export default class Arm {
  private direction = BABYLON.Vector3.Zero()
  private elbow = BABYLON.Vector3.Zero()
  private wrist = BABYLON.Vector3.Zero()
  private inverse = BABYLON.Matrix.Identity()
  private from = BABYLON.Vector3.Zero()
  private to = BABYLON.Vector3.Zero()
  private delta = BABYLON.Quaternion.Identity()
  private shoulderPose = BABYLON.Quaternion.Identity()
  private elbowPose = BABYLON.Quaternion.Identity()
  private active = false

  constructor(
    private upper: BABYLON.TransformNode,
    private lower: BABYLON.TransformNode,
    private hand: BABYLON.TransformNode,
    private side: number,
  ) {}

  static find(skeleton: BABYLON.Skeleton, names: Record<string, string> | undefined, side: 'left' | 'right') {
    const bone = (key: string, fallback: string) => skeleton.bones[skeleton.getBoneIndexByName(names?.[side + key] ?? side + fallback)]?.getTransformNode()
    const upper = bone('UpperArm', 'arm')
    const lower = bone('LowerArm', 'forearm')
    const hand = bone('Hand', 'hand')
    if (upper?.parent && lower?.parent && hand) return new Arm(upper, lower, hand, side === 'right' ? 1 : -1)
  }

  reach(p: number[], index: number, base: BABYLON.Vector3, yaw: number) {
    this.restore()
    const { upper, lower, hand, wrist, direction, elbow } = this
    wrist.set(p[index], p[index + 1], p[index + 2]).addInPlace(base)
    hand.computeWorldMatrix(true)
    const shoulder = upper.absolutePosition
    const a = BABYLON.Vector3.Distance(shoulder, lower.absolutePosition)
    const b = BABYLON.Vector3.Distance(lower.absolutePosition, hand.absolutePosition)
    wrist.subtractToRef(shoulder, direction)
    const distance = direction.length()
    if (distance < 0.001 || !a || !b) return
    direction.scaleInPlace(1 / distance)
    const reach = BABYLON.Scalar.Clamp(distance, Math.abs(a - b), a + b)
    const along = (a * a - b * b + reach * reach) / (2 * reach)
    // Bend down and out from the body, even when the hand crosses the chest.
    elbow.set(this.side * Math.cos(yaw), -1, -this.side * Math.sin(yaw))
    direction.scaleAndAddToRef(-BABYLON.Vector3.Dot(direction, elbow), elbow)
    if (elbow.lengthSquared() < 0.0001) BABYLON.Vector3.CrossToRef(direction, BABYLON.Axis.Y, elbow)
    elbow
      .normalize()
      .scaleInPlace(Math.sqrt(Math.max(0, a * a - along * along)))
      .addInPlace(shoulder)
    direction.scaleAndAddToRef(along, elbow)
    this.aim(upper, lower, elbow, this.shoulderPose)
    this.aim(lower, hand, wrist, this.elbowPose)
    this.active = true
  }

  private aim(joint: BABYLON.TransformNode, end: BABYLON.TransformNode, target: BABYLON.Vector3, saved: BABYLON.Quaternion) {
    const rotation = (joint.rotationQuaternion ??= joint.rotation.toQuaternion())
    saved.copyFrom(rotation)
    end.computeWorldMatrix(true)
    joint.parent!.getWorldMatrix().invertToRef(this.inverse)
    BABYLON.Vector3.TransformCoordinatesToRef(end.absolutePosition, this.inverse, this.from)
    BABYLON.Vector3.TransformCoordinatesToRef(target, this.inverse, this.to)
    this.from.subtractInPlace(joint.position).normalize()
    this.to.subtractInPlace(joint.position).normalize()
    BABYLON.Quaternion.FromUnitVectorsToRef(this.from, this.to, this.delta)
    this.delta.multiplyToRef(rotation, rotation)
  }

  restore() {
    if (!this.active) return
    this.upper.rotationQuaternion?.copyFrom(this.shoulderPose)
    this.lower.rotationQuaternion?.copyFrom(this.elbowPose)
    this.active = false
  }
}
