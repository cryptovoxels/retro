import type { CostumeAttachment } from '../../common/messages/costumes'
import { VOX_SCALE } from '../../common/vox-import/utils'
import cachedFetch from '../../web/src/helpers/cached-fetch'
import type { FeatureTemplate } from '../features/_metadata'
import { runCompute } from '../mono-pool'
import { lookPose } from './look-pose'

async function loadPiece(wid: string) {
  const { wearable } = await (await cachedFetch(`/api/collectibles/wearable/${wid}.json`)).json()
  if (wearable?.id !== wid || !wearable.hash || wearable.suppressed || wearable.token_id == null) throw new Error('Missing wearable')
  const { id, token_id, name, description, collection_id, author, hash, collection_name, collection_address, chain_id } = wearable
  const collectible = { id, token_id, name, description, collection_id, author, hash, collection_name, collection_address, chain_id }
  const url = BABYLON.Tools.PreprocessUrl(`/api/collectibles/${wid}/vox`)
  const { positions, size } = await runCompute((w) => w.loadVox({ url, flipX: true, megavox: false, timeoutMs: 10000 }))
  if (!positions?.length) throw new Error('Empty wearable')
  return { collectible, positions, width: size[0] }
}

export async function lookDisplay(parts: CostumeAttachment[]) {
  const pieces = new Map(await Promise.all([...new Set(parts.map((a) => a.wid))].map(async (id) => [id, await loadPiece(id)] as const)))
  const min = new BABYLON.Vector3(Infinity, Infinity, Infinity)
  const max = min.negate()
  const point = new BABYLON.Vector3()
  const children: FeatureTemplate[] = parts.map((part) => {
    const { collectible, width, positions } = pieces.get(part.wid)!
    const pose = lookPose(part, width)
    const rotation = BABYLON.Quaternion.FromEulerVector(BABYLON.Vector3.FromArray(pose.rotation))
    const transform = BABYLON.Matrix.Compose(BABYLON.Vector3.FromArray(pose.scale).scale(VOX_SCALE), rotation, BABYLON.Vector3.FromArray(pose.position))
    // Measure the actual vertices so even tilted shoes sit flush on the floor.
    for (let i = 0; i < positions.length; i += 3) {
      BABYLON.Vector3.TransformCoordinatesFromFloatsToRef(positions[i], positions[i + 1], positions[i + 2] - 0.01, transform, point)
      min.minimizeInPlace(point)
      max.maximizeInPlace(point)
    }
    return { type: 'collectible-model', url: '', collectible, tryable: true, showTryOnPopUp: false, ...pose }
  })
  const template: FeatureTemplate = { type: 'group', scale: [1, 1, 1], children }
  return { template, bounds: new BABYLON.BoundingBox(min, max) }
}
