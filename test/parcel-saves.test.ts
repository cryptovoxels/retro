import { afterEach, expect, test, vi } from 'vitest'
import Parcel from '../src/parcel'

vi.mock('../src/features/create', () => ({}))

function parcel(sandbox: boolean, socketAuth?: string) {
  return Object.assign(Object.create(Parcel.prototype), {
    id: 7499,
    owner: '0xABC',
    summary: { sandbox },
    socketAuth,
    grid: { patchParcel: vi.fn() },
    content: {},
    refreshVoxels: vi.fn(),
    onTileSetUpdate: new BABYLON.Observable(),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test.each(['Owner', 'Collaborator'])('%s saves sandbox builds', (role) => {
  const p = parcel(true, role)
  const edit = { voxels: { positions: [[1, 2, 3]], value: 5 } }
  p.sendPatch(edit)
  expect(p.grid.patchParcel).toHaveBeenCalledWith(p.id, edit)
})

test('owners can save before the subscription reply, visitors only practice', () => {
  vi.stubGlobal('user', { wallet: '0xabc' })
  const p = parcel(true)
  p.sendPatch({ features: { sign: null } })
  expect(p.grid.patchParcel).toHaveBeenCalledOnce()
  vi.stubGlobal('user', null)
  p.setTileset(false)
  p.socketAuth = 'Sandbox'
  p.sendPatch({ palette: [] })
  expect(p.grid.patchParcel).toHaveBeenCalledOnce()
})

test('a texture change and reset reach other builders without echoing', () => {
  const owner = parcel(false)
  const visitor = parcel(false)
  owner.grid.patchParcel.mockImplementation((_: number, patch: any) => visitor.receivePatch(patch))
  const url = 'ugc://parcel/7499/atlas.png'
  owner.setTileset(url)
  expect(visitor.tileset).toBe(url)
  expect(visitor.content.tileset).toBe(url)
  owner.setTileset(false)
  expect(visitor.tileset).toBeUndefined()
  expect(visitor.content.tileset).toBe(false)
  expect(visitor.refreshVoxels).toHaveBeenCalledTimes(2)
  expect(visitor.grid.patchParcel).not.toHaveBeenCalled()
})
