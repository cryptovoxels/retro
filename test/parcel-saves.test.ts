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

test('a connected buyer can build on the same parcel after a sale', () => {
  const p = parcel(false)
  const user = { wallet: '0xbuyer', parcels: [] }
  vi.stubGlobal('user', user)
  p.authFromSocket(undefined)
  expect(p.canEdit).toBe(false)
  p.updateMeta({ owner: '0xBuyer' })
  p.authFromSocket('Owner')
  expect(user.parcels).toContain(p)
  expect(p.canEdit).toBe(true)
  const patch = { voxels: { positions: [[1, 2, 3]], value: 17 } }
  p.sendPatch(patch)
  expect(p.grid.patchParcel).toHaveBeenCalledWith(p.id, patch)
  p.updateMeta({ owner: '0xnext' })
  p.authFromSocket(undefined)
  expect(p.canEdit).toBe(false)
  expect(user.parcels).not.toContain(p)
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
