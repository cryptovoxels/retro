import type ParcelBuilder from '../../server/parcel-builder'
import { getBlockId } from '../../common/content/blocks'
import { v5 as uuid } from 'uuid'
import { seeded } from '../../common/helpers/utils'

export function buildTimber(b: ParcelBuilder, face: string, index: number, pack: string) {
  const china = pack === 'chongqing'
  const rand = seeded((b.parcel.x1 * 7919 + b.parcel.z1 * 31) | 0)
  const common = (b.parcel as any).common
  const pick = Math.floor(rand() * 7)
  const style = common || (pick === 0 ? (china ? 'tea house' : 'tea shop') : pick === 1 ? (china ? 'river inn' : 'merchant house') : pick === 2 ? 'market stall' : pick === 3 ? 'courtyard house' : pick === 4 ? 'warehouse' : 'timber house')
  const side = face === 'e' || face === 'w'
  const width = side ? b.depth : b.width,
    depth = side ? b.width : b.depth
  const wood = getBlockId(6, 0),
    plaster = getBlockId(rand() < 0.3 ? (china ? 4 : 9) : china ? 5 : 13, 0),
    roof = getBlockId(15, 0),
    floor = getBlockId(1, 0)
  const mid = (width - 1) / 2
  const front = 2 + Math.floor(rand() * 4)
  const inset = 1 + Math.floor(rand() * Math.min(3, width / 6))
  const roofShape = Math.floor(rand() * 3)
  const tall = style === 'river inn' || style === 'merchant house' || style === 'warehouse'
  const level = tall ? 10 : 8
  const eave = Math.max(6, Math.min(b.height - 5, style === 'market stall' ? 7 : b.height - 5 - Math.floor(rand() * 4)))
  b.fill(0, 2, () => floor)
  b.fill(2, b.height, (x, y, z) => {
    const u = face === 'e' ? b.depth - 1 - z : face === 'w' ? z : face === 's' ? b.width - 1 - x : x
    const v = face === 'e' ? b.width - 1 - x : face === 'w' ? x : face === 's' ? z : b.depth - 1 - z
    if (common === 'market') {
      const back = v >= depth - 7 && v < depth - 1
      const wings = (u >= 1 && u < 5) || (u >= width - 5 && u < width - 1)
      const stall = back || (wings && v > 5 && v < depth - 7)
      if (!stall) return 0
      if (y === 7) return getBlockId(china ? 8 : 9, 0)
      const post = back ? u % 6 === 1 && (v === depth - 7 || v === depth - 2) : v % 6 === 1 && (u === 1 || u === width - 2)
      if (post && y < 7) return wood
      return y === 2 && (back ? v === depth - 6 && Math.abs(u - mid) > 2 : u === 4 || u === width - 5) ? wood : 0
    }
    if (common === 'temple') {
      const start = Math.floor(depth * 0.48)
      const hall = u >= 2 && u < width - 2 && v >= start && v < depth - 1
      if (hall) {
        const ridge = Math.min(u - 2, width - 3 - u, v - start, depth - 2 - v)
        const top = Math.min(b.height - 3, 12 + Math.floor(ridge * 0.75))
        if (y === top || (china && y === top + 4 && ridge > 3)) return roof
        if (y > top) return 0
        if (y === 10) return wood
        const wall = u === 2 || u === width - 3 || v === start || v === depth - 2
        if (!wall || (v === start && Math.abs(u - mid) < 3 && y < 7)) return 0
        return y < 10 ? (u % 5 === 2 || y === 5 ? wood : plaster) : 0
      }
      const gate = Math.abs(u - mid) < Math.min(7, width / 3) && v <= 3
      if (gate && y === 8 && v >= 1) return roof
      return gate && Math.abs(Math.abs(u - mid) - 4) < 0.75 && v === 2 && y < 8 ? wood : 0
    }
    const courtyard = style === 'courtyard house' && u > width * 0.3 && u < width * 0.7 && v > front + 2 && v < depth * 0.7
    if (courtyard) return 0
    const rise = Math.floor((roofShape === 0 ? Math.min(u, width - 1 - u, v, depth - 1 - v) : roofShape === 1 ? Math.min(u, width - 1 - u) : Math.min(v, depth - 1 - v)) * (china ? 0.8 : 0.6))
    const top = Math.min(b.height - 3, eave + rise + (china && (u < 2 || u >= width - 2) ? 1 : 0))
    if (y === top && v >= 1) return roof
    if (y > top || y >= eave) return 0
    if (china && tall && v < front && y > 6 && (y - 2) % level === 0) return wood
    if (china && tall && v === 1 && y > 6 && (y - 3) % level === 0 && Math.abs(u - mid) > 2) return wood
    if (v < front) return (u === inset || u === width - 1 - inset) && (v === 1 || y === eave - 1) ? wood : 0
    const edge = u === inset || u === width - 1 - inset || v === front || v === depth - 2
    if (u < inset || u > width - 1 - inset || v > depth - 2) return 0
    if (!edge) {
      if (tall && y > 2 && y % level === 0) return wood
      if (tall && u === inset + 1 && v >= front && y === Math.min(level - 1, v - front)) return wood
      return 0
    }
    if (style === 'market stall' && v === front && y < eave - 1 && u > 1 && u < width - 2) return y === 2 && Math.abs(u - mid) > 2 ? wood : 0
    if (v === front && Math.abs(u - mid) < 2 && y < 5) return 0
    if (u === inset || u === width - 1 - inset || y % 6 === 0 || u % 6 === 1) return wood
    return y % 6 >= 2 && y % 6 <= 4 && u % 6 >= 2 && u % 6 <= 4 ? getBlockId(2, 0) : plaster
  })
  const yaw = ((({ n: 0, e: 1, s: 2, w: -1 } as any)[face] || 0) * Math.PI) / 2
  const features: any[] = []
  const id = [pack, b.parcel.x1, b.parcel.z1].join('/')
  function feature(u: number, y: number, v: number, record: any) {
    const a = (u - width / 2) / 2,
      d = (depth / 2 - v) / 2
    features.push({ uuid: uuid(id + '/' + features.length, uuid.URL), position: [0.25 + a * Math.cos(yaw) + d * Math.sin(yaw), y, 0.25 + d * Math.cos(yaw) - a * Math.sin(yaw)], rotation: [0, yaw, 0], ...record })
  }
  const lights = common === 'temple' ? [mid - 4, mid + 4] : [2.5, width - 2.5]
  const lightY = common === 'temple' ? 3.6 : common === 'market' ? 3.3 : eave / 2 - 0.7
  const lightV = common === 'market' ? depth - 4 : 2
  for (const u of lights) {
    feature(u, lightY, lightV, { type: 'vox-model', url: '/models/artpacks/' + pack + '/lantern.vox', scale: [2, 2, 2] })
    feature(u, lightY + 0.3, lightV, { type: 'lantern', color: china ? '#ffd39a' : '#ffe6bd', scale: [0.2, 0.2, 0.2] })
  }
  if (index % 8 === 0 && !common) feature(2, eave / 2, 1, { type: 'vox-model', url: '/models/artpacks/' + pack + '/flag.vox', scale: [2, 2, 2], animation: 'flag' })
  if (style !== 'timber house')
    feature(width / 2, common ? 4.3 : (eave - 1) / 2 + 0.75, common === 'market' ? depth - 6 : 2.8, {
      type: 'sign',
      text:
        common === 'temple'
          ? '\u5bfa'
          : common === 'market'
            ? '\u5e02'
            : china
              ? style === 'tea house'
                ? '\u8336'
                : style === 'river inn'
                  ? '\u5ba2\u6808'
                  : '\u5e02'
              : style === 'tea shop'
                ? '\u8336'
                : style === 'merchant house'
                  ? '\u5546'
                  : '\u5e02',
      scale: [1, 1, 1],
    })
  if (!china && !common) feature(width / 2, 2.8, front - 0.1, { type: 'vox-model', url: '/models/artpacks/osaka/noren.vox', scale: [2, 2, 2] })
  return { ...b.serialize, features, building: style }
}
