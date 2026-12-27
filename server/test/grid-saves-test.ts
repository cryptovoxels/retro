import { EventEmitter } from 'events'
import { createServer } from 'http'
import { afterEach, expect, it, vi } from 'vitest'
import GridSocket from '../grid/GridSocket'
import Parcel from '../parcel'

vi.mock('../auth-parcel', () => ({ default: async () => 'Owner' }))
vi.mock('../pg', () => ({ default: { query: vi.fn().mockResolvedValue({ rows: [] }) } }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('flushes only changed features without overwriting new guestbook signatures', async () => {
  vi.useFakeTimers()
  const grid = new GridSocket(createServer(), '/grid', async () => null, { publish() {}, subscribe() {} })
  const read = vi.spyOn(Parcel, 'getState').mockResolvedValue({ book: { signatures: {} } })
  const save = vi.spyOn(Parcel, 'patchState').mockResolvedValue({} as any)
  await grid.publishParcelStatePatch(42, { music: { playing: true } })
  await grid.publishParcelStatePatch(42, { light: { live: 1 } })
  await vi.advanceTimersByTimeAsync(2000)
  expect(read).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledWith(42, { music: { playing: true }, light: { live: 1 } })
  await grid.publishParcelStatePatch(42, { light: {} })
  await vi.advanceTimersByTimeAsync(2000)
  expect(save).toHaveBeenLastCalledWith(42, { light: {} })
})

it('keeps edits when a builder disconnects during auth and batches by parcel', async () => {
  vi.useFakeTimers()
  const grid = new GridSocket(createServer(), '/grid', async () => null, { publish() {}, subscribe() {} })
  vi.spyOn(Parcel, 'loadRef').mockImplementation(async (id) => new Parcel({ id }))
  const saved = new Map()
  const edit = vi.spyOn(Parcel, 'edit').mockImplementation(async (id, apply) => {
    const parcel = new Parcel({ id })
    apply(parcel)
    saved.set(id, parcel.content)
  })
  function connect() {
    const ws = new EventEmitter()
    ;(grid as any).wss.emit('connection', ws, {})
    return ws
  }
  const first = connect()
  const second = connect()
  const tileset = 'ugc://parcel/7499/test.png'
  first.emit('message', JSON.stringify({ type: 'patch', parcelId: 7499, patch: { tileset } }))
  first.emit('close')
  second.emit('message', JSON.stringify({ type: 'patch', parcelId: 7499, patch: { brightness: 2 } }))
  second.emit('message', JSON.stringify({ type: 'patch', parcelId: 42, patch: { brightness: 3 } }))
  await vi.advanceTimersByTimeAsync(1000)
  expect(edit).toHaveBeenCalledTimes(2)
  expect(saved.get(7499)).toMatchObject({ tileset, brightness: 2 })
  expect(saved.get(42)).toMatchObject({ brightness: 3 })
})
