import { seeded } from '../../common/helpers/utils'
import { getBlockId } from '../../common/content/blocks'
import type { VillageOpts, VillageParcel } from '../../web/src/admin/village'
import type { Road } from '../texas/layout'
import { drafts, timberHeight, canalCenter } from './utils'

export function timber(opts: VillageOpts, pack: string) {
  const rand = seeded(opts.reroll + (pack === 'chongqing' ? 68 : 56))
  const china = pack === 'chongqing'
  const parcels: VillageParcel[] = []
  const roads: Road[] = []
  const names = opts.streets.length ? opts.streets : drafts[pack].streets.split('\n')
  const span = Math.ceil(Math.sqrt(opts.count * opts.area) * 0.9)
  function lane(points: number[][], name: string, width = 3, bridge = false) {
    for (let i = 1; i < points.length; i++) {
      const [x, z] = points[i - 1],
        [xx, zz] = points[i]
      roads.push({ x1: Math.min(x, xx), x2: Math.max(x, xx) + width, z1: Math.min(z, zz), z2: Math.max(z, zz) + width, name, ...(bridge && { bridge }) })
    }
  }
  if (china) {
    let x = -8,
      z = -span + 8
    for (let n = 0; z < span - 12; n++) {
      const zz = Math.min(span - 8, z + 12 + Math.floor(rand() * 9))
      const xx = Math.round((rand() - 0.5) * 28)
      lane(
        [
          [x, z],
          [x, zz],
          [xx, zz],
        ],
        names[n % names.length],
      )
      for (const dir of [-1, 1]) {
        const end = dir * Math.round(span * (0.62 + rand() * 0.3))
        const bend = Math.round((x + end) / 2)
        const dz = Math.floor(rand() * 9) - 4
        lane(
          [
            [x, zz],
            [bend, zz],
            [bend, zz + dz],
            [end, zz + dz],
          ],
          names[n % names.length],
          2,
        )
      }
      x = xx
      z = zz
    }
  } else {
    for (const bank of [-1, 1]) {
      let z = canalCenter(-span) + (bank < 0 ? -11 : 8)
      for (let x = -span; x < span; x += 8) {
        const zz = canalCenter(x + 8) + (bank < 0 ? -11 : 8)
        lane(
          [
            [x, z],
            [x + 8, z],
            [x + 8, zz],
          ],
          names[bank < 0 ? 0 : 1],
        )
        if ((x + span) % 24 === 0) {
          const end = bank * Math.round(span * (0.65 + rand() * 0.3))
          const bend = z + bank * (12 + Math.floor(rand() * 8))
          const dx = Math.floor(rand() * 13) - 6
          lane(
            [
              [x, z],
              [x, bend],
              [x + dx, bend],
              [x + dx, end],
            ],
            names[bank < 0 ? 2 : 3],
            2,
          )
        }
        z = zz
      }
    }
    for (const x of [-Math.round(span * 0.66), 0, Math.round(span * 0.61)]) {
      const z = canalCenter(x)
      lane(
        [
          [x, z - 13],
          [x, z + 13],
        ],
        names[3],
        3,
        true,
      )
    }
  }
  const side = Math.max(5, Math.round(Math.sqrt(opts.area)))
  const overlap = (a: Road, b: Road) => a.x1 < b.x2 && a.x2 > b.x1 && a.z1 < b.z2 && a.z2 > b.z1
  function frontage(p: Road) {
    const mx = Math.floor((p.x1 + p.x2) / 2),
      mz = Math.floor((p.z1 + p.z2) / 2)
    for (const r of roads) {
      if (r.x1 <= mx - 1 && r.x2 >= mx + 1) {
        if (r.z2 === p.z1) return { door: 's' as const, road: r, x: mx, z: p.z1 - 1 }
        if (r.z1 === p.z2) return { door: 'n' as const, road: r, x: mx, z: p.z2 }
      }
      if (r.z1 <= mz - 1 && r.z2 >= mz + 1) {
        if (r.x2 === p.x1) return { door: 'w' as const, road: r, x: p.x1 - 1, z: mz }
        if (r.x1 === p.x2) return { door: 'e' as const, road: r, x: p.x2, z: mz }
      }
    }
  }
  function fits(p: Road, self?: Road) {
    if (Math.abs((p.x1 + p.x2) / 2) > span * 1.2 || Math.abs((p.z1 + p.z2) / 2) > span * 1.2) return false
    if (roads.some((r) => overlap(p, r)) || parcels.some((q) => q !== self && overlap(p, q))) return false
    if (!china) for (let x = p.x1; x < p.x2; x++) if (p.z1 < canalCenter(x) + 7 && p.z2 > canalCenter(x) - 7) return false
    return !!frontage(p)
  }
  function seed(small = false) {
    const r = roads[Math.floor(rand() * roads.length)]
    if (r.bridge) return false
    const along = r.x2 - r.x1 >= r.z2 - r.z1
    const width = small ? 4 + Math.floor(rand() * 4) : 4 + Math.floor(rand() * side * 1.1)
    const depth = small ? 4 + Math.floor(rand() * 4) : 4 + Math.floor(rand() * side)
    const north = rand() < 0.5
    const at = Math.floor((along ? r.x1 : r.z1) + rand() * Math.max(1, (along ? r.x2 - r.x1 : r.z2 - r.z1) - 2)) - Math.floor(width / 2)
    const p = along ? { x1: at, x2: at + width, z1: north ? r.z2 : r.z1 - depth, z2: north ? r.z2 + depth : r.z1 } : { z1: at, z2: at + width, x1: north ? r.x2 : r.x1 - depth, x2: north ? r.x2 + depth : r.x1 }
    if (!fits(p)) return false
    parcels.push({ ...p, id: 0, y1: 0, y2: 0, address: '', door: 's', material: getBlockId(6, 0) })
    return true
  }
  function grow(rounds: number) {
    for (let n = 0; n < rounds * parcels.length; n++) {
      const p = parcels[Math.floor(rand() * parcels.length)]
      if (!p) break
      const q = { ...p },
        edge = Math.floor(rand() * 4),
        amount = 1 + Math.floor(rand() * 3)
      if (edge === 0) q.x1 -= amount
      if (edge === 1) q.x2 += amount
      if (edge === 2) q.z1 -= amount
      if (edge === 3) q.z2 += amount
      if (q.x2 - q.x1 <= side * 2 && q.z2 - q.z1 <= side * 2 && fits(q, p)) Object.assign(p, q)
    }
  }
  // Over-seed, grow chunky plots, erode the crowded edges, then backfill the scars.
  for (let tries = 0; tries < opts.count * 120 && parcels.length < Math.ceil(opts.count * 1.2); tries++) seed()
  grow(10)
  for (let i = parcels.length - 1; i >= 0; i--) {
    const p = parcels[i],
      edge = Math.hypot((p.x1 + p.x2) / 2, (p.z1 + p.z2) / 2) / span
    if (rand() < 0.18 + edge * 0.12 || parcels.length > opts.count) parcels.splice(i, 1)
  }
  grow(4)
  for (let tries = 0; tries < opts.count * 500 && parcels.length < opts.count; tries++) seed(tries > opts.count * 60)
  grow(3)
  const commons = [...parcels].sort((a, b) => (b.x2 - b.x1) * (b.z2 - b.z1) - (a.x2 - a.x1) * (a.z2 - a.z1)).slice(0, 4)
  for (const [i, p] of parcels.entries()) {
    const front = frontage(p)!
    p.door = front.door
    p.address = i + 1 + ' ' + front.road.name
    p.y1 = timberHeight(front.x, front.z, pack)
    p.y2 = p.y1 + Math.max(6, Math.round(opts.height * (0.65 + rand() * (china ? 1.6 : 0.9)))) + 1
    const common = commons.indexOf(p)
    if (common >= 0) {
      p.is_common = true
      p.common = common % 2 ? 'market' : 'temple'
      p.y2 = p.y1 + (common % 2 ? 7 : 14)
    }
  }
  const r = roads[0]
  return { parcels, roads, spawn: [r.x1 + 1, r.z1 + 1] as [number, number] }
}
