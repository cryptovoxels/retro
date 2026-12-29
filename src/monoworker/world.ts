import { RBush3D } from 'rbush-3d'
import { parcelIndex } from '../../common/utils'
import { avatarWallet } from '../../common/messages/avatar-ref'
import type { CachedParcelsMessage, ApiParcelMessage } from '../../common/messages/api-parcels'
import { packIds } from '../../common/helpers/bloom'
import { getBufferFromVoxels, getFieldShape } from '../../common/voxels/helpers'

export type Lot = Pick<CachedParcelsMessage['parcels'][number], 'id' | 'hash' | 'x1' | 'x2' | 'y1' | 'y2' | 'z1' | 'z2'>
const index = new RBush3D(10)
const lots = new Map<number, Lot & { visible?: boolean }>()
let ready: Promise<void> | undefined

export function loadIndex(refresh = false): Promise<void> {
  if (ready && !refresh) return ready
  const request: Promise<void> = parcelIndex(refresh)
    .then((data) => {
      if (ready !== request) return ready
      index.clear()
      lots.clear()
      index.load(
        data.parcels.map((p) => {
          lots.set(p.id, p)
          return { minX: p.x1, minY: p.y1, minZ: p.z1, maxX: p.x2, maxY: p.y2, maxZ: p.z2, id: p.id }
        }),
      )
    })
    .catch((error) => {
      if (ready === request) ready = undefined
      throw error
    })
  ready = request
  return request
}

export async function updateHash(id: number, hash: string) {
  const lot = lots.get(id)
  if (lot) lot.hash = hash
}

export async function nearbyLots(position: number[], radius: number): Promise<Lot[]> {
  await loadIndex()
  const [x, y, z] = position
  return index.search({ minX: x - radius, minY: y - radius, minZ: z - radius, maxX: x + radius, maxY: y + radius, maxZ: z + radius }).map((box: any) => lots.get(box.id)!)
}

export async function tagSpot(wallet: string | null, current: number, visited: Set<number>) {
  const { parcels } = await parcelIndex()
  const spots = parcels.filter((p) => {
    if (p.id === current || !(p.x2 > p.x1 && p.z2 > p.z1)) return false
    if (p.sandbox) return true
    return wallet && (avatarWallet(p.owner).toLowerCase() === wallet || p.parcel_users?.some((u) => (u.role === 'owner' || u.role === 'contributor') && u.owner.toLowerCase() === wallet))
  })
  if (!spots.length) return
  const fresh = spots.filter((p) => !visited.has(p.id))
  const choices = fresh.length ? fresh : spots
  const p = choices[Math.floor(Math.random() * choices.length)]
  return destination(p, !fresh.length)
}

function destination(p: Lot, reset: boolean) {
  return { id: p.id, x: (p.x1 + p.x2) / 2, y: p.y1, z: (p.z1 + p.z2) / 2, reset }
}

export async function wompSpot(active: Record<number, number>, current: number | undefined, visited: Set<number>) {
  await loadIndex()
  const spots = Object.keys(active)
    .map(Number)
    .filter((id) => id !== current && active[id] > 0 && lots.get(id)?.visible)
    .sort((a, b) => active[b] - active[a])
  if (!spots.length) return
  const next = spots.find((id) => !visited.has(id))
  return destination(lots.get(next ?? spots[0])!, next === undefined)
}

// The caller owns residency. This worker only fetches and decodes the requested batch.
export async function fetchLots(ids: number[], signal: AbortSignal) {
  await loadIndex()
  if (signal.aborted) return []
  let records: ApiParcelMessage['parcel'][] = []
  try {
    const pack = packIds(ids.map((id) => `${id}:${lots.get(id)?.hash}`))
    const response = await fetch(new URL(`/grid/parcels/${pack}.pack`, self.location.origin), { signal })
    if (response.ok) records = (await response.json()).parcels || []
  } catch (error) {
    if (signal.aborted) return []
  }
  const result = []
  for (const id of ids) {
    if (signal.aborted) break
    try {
      let record = records.find((p) => p.id === id)
      if (!record) {
        const response = await fetch(new URL(`/grid/parcels/${id}?hash=${lots.get(id)?.hash}`, self.location.origin), { signal })
        if (!response.ok) continue
        const data: ApiParcelMessage = await response.json()
        if (!data.success) continue
        record = data.parcel
      }
      let field: ReturnType<typeof getBufferFromVoxels>
      try {
        field = getBufferFromVoxels({ ...record, fieldShape: getFieldShape(record) })
      } catch {
        // A broken voxel field must not prevent the parcel's features from loading.
      }
      result.push({ record: { ...lots.get(id), ...record } as any, field })
    } catch (error) {
      if (!signal.aborted) console.warn(`Parcel ${id} could not load`, error)
    }
  }
  return result
}
