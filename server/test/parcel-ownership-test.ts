import { expect, it, vi } from 'vitest'
import Parcel from '../parcel'
import db from '../pg'
import { getContract } from '../lib/utils'
import queryParcel from '../handlers/query-parcel'

vi.mock('../pg', () => ({ default: { query: vi.fn().mockResolvedValue({ rows: [] }) } }))
vi.mock('../lib/utils', () => ({ getContract: vi.fn() }))

it('publishes ownership changes to the grid without saving over the build', async () => {
  const parcel = new Parcel({ id: 42, minted: true, owner: 'seller' })
  const notify = vi.spyOn(parcel, 'broadcastMeta')
  const save = vi.spyOn(parcel, 'save')
  vi.mocked(getContract).mockResolvedValue({ exists: async () => true, ownerOf: async () => 'Buyer' } as any)
  await parcel.queryContract()
  expect(db.query).toHaveBeenCalledWith('embedded/update-parcel-owner', expect.not.stringContaining('content'), ['Buyer', true, 42])
  expect(parcel.owner).toBe('Buyer')
  expect(save).not.toHaveBeenCalled()
  parcel.owner = 'buyer'
  await parcel.queryContract()
  expect(notify).toHaveBeenCalledOnce()
})

it('reports a failed contract check without marking the parcel unminted', async () => {
  const parcel = new Parcel({ id: 42, minted: true, owner: 'seller' })
  const load = vi.spyOn(Parcel, 'load').mockResolvedValueOnce(parcel)
  const notify = vi.spyOn(parcel, 'broadcastMeta')
  vi.mocked(getContract).mockResolvedValue({ exists: vi.fn().mockRejectedValue(new Error('offline')) } as any)
  const json = vi.fn()
  await queryParcel({ params: { id: '42' } } as any, { json } as any)
  load.mockRestore()
  expect(json).toHaveBeenCalledWith({ success: false })
  expect(parcel.minted).toBe(true)
  expect(parcel.owner).toBe('seller')
  expect(notify).not.toHaveBeenCalled()
})
