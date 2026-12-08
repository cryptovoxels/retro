import { expect, it } from 'vitest'
import { inflateSync } from 'node:zlib'
import { islandLayout, islandSurface } from '../src/monoworker/island'
import { unpackGround } from '../common/voxels/ground-bytes'
import { englishName, islandSlug } from '../common/helpers/utils'
import { drafts, artpacks, timberHeight, canalCenter } from '../islands/timber/utils'
import { groundMesh } from '../src/monoworker/ground-mesh'
import ParcelBuilder from '../server/parcel-builder'

for (const pack of ['chongqing', 'osaka']) {
  const draft = drafts[pack]
  const options = { ...draft, streets: draft.streets.split('\n') }
  it('keeps ' + pack + ' parcels separate, on streets, and deterministic', () => {
    for (const reroll of [0, 1, 9]) {
      const layout = islandLayout({ ...options, reroll })
      const { parcels, roads } = layout
      expect(parcels).toHaveLength(draft.count)
      expect(islandLayout({ ...options, reroll })).toEqual(layout)
      expect(new Set(parcels.map((p) => p.address)).size).toBe(draft.count)
      expect(new Set(parcels.map((p) => [p.x2 - p.x1, p.z2 - p.z1].join('/'))).size).toBeGreaterThan(25)
      expect(parcels.filter((p) => p.common === 'temple')).toHaveLength(2)
      expect(parcels.filter((p) => p.common === 'market')).toHaveLength(2)
      const connected = new Set([roads[0]])
      for (let n = 0; n < roads.length; n++) for (const r of roads) if ([...connected].some((q) => q.x1 <= r.x2 && q.x2 >= r.x1 && q.z1 <= r.z2 && q.z2 >= r.z1)) connected.add(r)
      expect(connected.size).toBe(roads.length)
      for (const p of parcels) {
        expect(parcels.some((q) => p !== q && q.x1 < p.x2 && q.x2 > p.x1 && q.z1 < p.z2 && q.z2 > p.z1)).toBe(false)
        expect(roads.some((r) => r.x1 < p.x2 && r.x2 > p.x1 && r.z1 < p.z2 && r.z2 > p.z1)).toBe(false)
        const mx = Math.floor((p.x1 + p.x2) / 2),
          mz = Math.floor((p.z1 + p.z2) / 2)
        expect(
          roads.some((r) => (p.door === 's' || p.door === 'n' ? r.x1 <= mx - 1 && r.x2 >= mx + 1 && (p.door === 's' ? r.z2 === p.z1 : r.z1 === p.z2) : r.z1 <= mz - 1 && r.z2 >= mz + 1 && (p.door === 'w' ? r.x2 === p.x1 : r.x1 === p.x2))),
        ).toBe(true)
        if (pack === 'osaka') for (let x = p.x1; x < p.x2; x++) expect(p.z1 >= canalCenter(x) + 7 || p.z2 <= canalCenter(x) - 7).toBe(true)
      }
    }
  })

  it('builds ' + pack + ' terrain and doors at their street height', () => {
    const { parcels, roads, spawn } = islandLayout(options)
    const surface = islandSurface(parcels, roads, pack, draft.center, 0)
    const bytes = Buffer.from(unpackGround(surface.ground!))
    const x = bytes.readInt32LE(0),
      z = bytes.readInt32LE(4),
      w = bytes.readInt32LE(8),
      d = bytes.readInt32LE(12)
    const at = (wx: number, wz: number, y: number) => bytes[16 + y * w * d + (wz + draft.center[1] * 100 - z) * 2 * w + (wx + draft.center[0] * 100 - x) * 2]
    expect(at(...spawn, 3 + timberHeight(spawn[0], spawn[1], pack) * 2)).not.toBe(255)
    expect(surface.content.artpack).toBe(pack)
    const layers = pack === 'chongqing' ? 64 : 16
    expect(bytes.length).toBe(16 + w * d * layers)
    for (const p of parcels) {
      const mx = Math.floor((p.x1 + p.x2) / 2),
        mz = Math.floor((p.z1 + p.z2) / 2)
      const roadX = p.door === 'w' ? p.x1 - 1 : p.door === 'e' ? p.x2 : mx
      const roadZ = p.door === 's' ? p.z1 - 1 : p.door === 'n' ? p.z2 : mz
      const y = 3 + p.y1 * 2
      expect(at(roadX, roadZ, y)).not.toBe(255)
      expect(at(roadX, roadZ, y + 1)).toBe(255)
      expect(at(p.x1, p.z1, y)).not.toBe(255)
    }
    if (pack === 'osaka') {
      expect(surface.lakes.coordinates.length).toBeGreaterThan(0)
      const bridges = roads.filter((r) => 'bridge' in r && r.bridge)
      expect(bridges).toHaveLength(3)
      for (const r of bridges) {
        const x = r.x1 + 1,
          z = canalCenter(x)
        expect(at(x, z, 2)).toBe(255)
        expect(at(x, z, 6)).toBe(6)
        expect(at(r.x1, z, 9)).toBe(6)
      }
      expect(at(15, canalCenter(15), 3)).toBe(255)
    } else {
      expect(Math.max(...parcels.map((p) => p.y1)) - Math.min(...parcels.map((p) => p.y1))).toBeGreaterThan(18)
      expect(new Set(parcels.map((p) => p.y1)).size).toBeGreaterThan(20)
      const mesh = groundMesh(bytes)
      expect(mesh.indices.length).toBeGreaterThan(0)
      expect(mesh.positions.some((v, i) => i % 3 === 1 && v > 24)).toBe(true)
    }
  })

  it('builds accessible ' + pack + ' houses with roofs, native signs, and flags', () => {
    const { parcels } = islandLayout(options)
    const styles = new Set<string>()
    for (const face of ['n', 's', 'e', 'w']) {
      for (const [i, p] of parcels.entries()) {
        const b = ParcelBuilder.Village({ ...p, height: p.y2 - p.y1 }, p.material, face, pack, i) as any
        const bytes = inflateSync(Buffer.from(b.voxels, 'base64'))
        const w = (p.x2 - p.x1) * 2,
          h = (p.y2 - p.y1) * 2,
          d = (p.z2 - p.z1) * 2
        expect(bytes.length).toBe(w * h * d * 2)
        const cell = (x: number, y: number, z: number) => bytes.readUInt16LE(((x * h + y) * d + z) * 2)
        const mx = Math.floor(w / 2),
          mz = Math.floor(d / 2)
        for (let y = 2; !p.is_common && y < 7; y++) {
          for (let v = 0; v <= 5; v++) {
            const x = face === 'e' ? w - 1 - v : face === 'w' ? v : mx
            const z = face === 'n' ? d - 1 - v : face === 's' ? v : mz
            expect(cell(x, y, z)).toBe(0)
          }
        }
        expect(b.features.some((f: any) => f.type === 'lantern')).toBe(true)
        if (p.is_common) expect(b.building).toBe(p.common)
        expect(b.features.some((f: any) => f.url?.endsWith('/flag.vox'))).toBe(i % 8 === 0 && !p.is_common)
        styles.add(b.building)
      }
    }
    expect(styles.size).toBeGreaterThanOrEqual(7)
    expect(artpacks[pack].ground).toMatch(/-ground.png$/)
    expect(englishName(draft.name)).toBe(draft.other_name)
    expect(islandSlug(draft.name, draft.other_name)).toBe(pack)
  })
}
