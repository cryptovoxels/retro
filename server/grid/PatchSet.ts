import { throttle } from 'lodash'
import { Patch } from '../../common/messages/grid'
import { getVoxelsFromBuffer } from '../../common/voxels/helpers'
import { revokeGuestPassesForFeature } from '../controllers/guest-passes'
import { livekitService } from '../controllers/livekit'
import log from '../lib/logger'
import db from '../pg'
import Parcel from '../parcel'
import { GridShardMessage } from './GridShardMessage'

const SYNC_WAIT = 1000

export class PatchSet {
  private pending = new Map<number, Patch[]>()
  private sync = throttle(() => this.flush(), SYNC_WAIT, { leading: false, trailing: true })

  constructor(private publishShardMessage: (message: GridShardMessage) => void) {}

  add(parcelId: number, patch: Patch): void {
    const batch = this.pending.get(parcelId)
    if (batch) batch.push(patch)
    else this.pending.set(parcelId, [patch])
    this.sync()
  }

  private flush() {
    this.pending.forEach(async (patches, id) => {
      this.pending.delete(id)
      let shouldUpdateParcelScript = false
      const deletedShowboxUuids: string[] = []
      const apply = (parcel: Parcel) => {
        patches.forEach((patch) => {
          if (!parcel.content) {
            parcel.content = {}
          }

          if (!Array.isArray(parcel.content.features)) {
            parcel.content.features = []
          }

          if ('features' in patch && typeof patch.features === 'object' && patch.features) {
            Object.entries(patch.features).forEach(([uuid, value]) => {
              const feature = parcel.getFeatureByUuid(uuid)

              if (value && 'uuid' in value) {
                value.uuid = uuid // just to make sure nothing sneaky going on
              }

              // Groups are currently sending the children to the database and that's bad.
              value && delete value.children

              if (feature) {
                if (!value) {
                  if (feature.type === 'showbox') {
                    deletedShowboxUuids.push(uuid)
                  }
                  // clear out all instances of this ID (just in case we're dealing with item duplication)
                  parcel.content.features = parcel.content.features.filter((f: any) => f?.uuid !== uuid)
                } else {
                  // update the feature in place using the patch
                  Object.assign(feature, value)
                }
              } else if (value && value.uuid) {
                parcel.content.features.push(value)
              }
            })
          }

          if ('voxels' in patch && typeof patch.voxels === 'object') {
            const voxels = patch.voxels as { positions: [number, number, number][]; value: number }
            const positions = voxels.positions
            const value = voxels.value

            const f = parcel.loadField()!

            for (const v of positions) {
              f.set(...v, value)
            }

            parcel.voxels = getVoxelsFromBuffer(f.data.buffer)
          }

          if ('voxels' in patch && typeof patch.voxels === 'string') {
            parcel.voxels = patch.voxels
          }

          if ('palette' in patch && Array.isArray(patch.palette)) {
            parcel.content.palette = patch.palette
          }

          if ('tileset' in patch) {
            parcel.content.tileset = patch.tileset
          }

          if ('brightness' in patch && typeof patch.brightness === 'number') {
            parcel.content.brightness = patch.brightness
          }

          // If shouldUpdateParcelScript is already true, no need to re-update it.
          shouldUpdateParcelScript = shouldUpdateParcelScript ? shouldUpdateParcelScript : hasScript(patch)
        })
      }

      try {
        await Parcel.edit(id, apply)

        for (const featureUuid of deletedShowboxUuids) {
          revokeGuestPassesForFeature(db, livekitService, id, featureUuid).catch(() => {})
        }

        if (shouldUpdateParcelScript) {
          // We need to wait for the parcel to be saved, so the things that respond to this event can reload the latest script-affecting features
          this.publishShardMessage({ type: 'scriptUpdate', payload: { parcelId: id } })
        }
      } catch (e) {
        log.error(`Could not save parcel ${id}`, e)
      }
    })
  }
}

function hasScript(patch: { features?: any }) {
  if (!patch.features) {
    return false
  }
  const features = Object.values(patch.features) as any[]
  const scripted = features?.find((f) => f?.script)
  return !!scripted
}
