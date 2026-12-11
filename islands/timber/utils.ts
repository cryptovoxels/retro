import texas from '../texas/artpack.json'
import chongqing from '../chongqing/draft.json'
import osaka from '../osaka/draft.json'

export const drafts: Record<string, any> = { chongqing, osaka }
export const artpacks: Record<string, { atlas: string; ground: string; groundPages: { color: string }[] }> = { 'texas-thrift': texas }
for (const name of ['chongqing', 'osaka']) {
  const path = '/artpacks/' + name + '/'
  artpacks[name] = { atlas: '/textures/' + name + '-timber.png', ground: path + name + '-ground.png', groundPages: Array.from({ length: 4 }, () => ({ color: path + name + '-ground.png' })) }
}

export function canalCenter(x: number) {
  return Math.round(4 * Math.sin(x / 18) + x * 0.06)
}

export function timberHeight(x: number, z: number, pack: string) {
  if (pack !== 'chongqing') return 0
  // A steep hillside, broken by a ridge, with half-metre walking steps.
  return Math.round(Math.max(0, Math.min(25, 9 + z * 0.22 + x * 0.07 + 3 * Math.sin(x / 19))) * 2) / 2
}
