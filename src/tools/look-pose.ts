import type { CostumeAttachment } from '../../common/messages/costumes'
import { VOX_SCALE } from '../../common/vox-import/utils'
import idle from './idle-bones.json'

// avatar.glb bone matrices at Idle + 8 frames, facing +Z with the feet at y=0.
export function lookPose(a: CostumeAttachment, width: number) {
  const tryBone = a.bone.toLowerCase() as keyof typeof idle
  if (!Array.isArray(idle[tryBone])) throw Error('Unknown attachment point: ' + a.bone)
  const tryRotation = a.rotation.map(BABYLON.Tools.ToRadians)
  const [x, y, z] = tryRotation
  const fit = BABYLON.Matrix.Compose(BABYLON.Vector3.FromArray(a.scaling), BABYLON.Quaternion.FromEulerAngles(x, y, z), BABYLON.Vector3.FromArray(a.position))

  // Collectible models mirror X across the padded voxel grid. Wearables do not.
  const flip = BABYLON.Matrix.Scaling(-1, 1, 1)
  flip.setTranslationFromFloats(VOX_SCALE * (4 + (width % 2)), 0, 0)
  const world = flip.multiply(fit).multiply(BABYLON.Matrix.FromArray(idle[tryBone]))
  const scale = new BABYLON.Vector3()
  const rotation = new BABYLON.Quaternion()
  const position = new BABYLON.Vector3()
  world.decompose(scale, rotation, position)
  // Cancel the feature's local Z nudge.
  position.addInPlace(BABYLON.Vector3.TransformNormal(new BABYLON.Vector3(0, 0, 0.01 * VOX_SCALE), world))
  return { position: position.asArray(), rotation: rotation.toEulerAngles().asArray(), scale: scale.asArray(), tryBone, tryPosition: a.position, tryRotation, tryScale: a.scaling }
}
