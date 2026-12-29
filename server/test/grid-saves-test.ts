import { EventEmitter } from 'events'
import { createServer } from 'http'
import { afterEach, expect, it, vi } from 'vitest'
import GridSocket from '../grid/GridSocket'
import Parcel from '../parcel'

vi.mock('../auth-parcel', () => ({ default: async (parcel: Parcel) => (parcel.id === 7 ? false : 'Owner') }))
vi.mock('../pg', () => ({ default: { query: vi.fn().mockResolvedValue({ rows: [] }) } }))

it('relays live ink only to parcel subscribers without saving the preview', async () => {
  vi.useFakeTimers()
  const grid = new GridSocket(createServer(), '/grid', async () => null, {
    publish: (message) => (grid as any).worldGridShard.handleShardMessage(message),
    subscribe() {},
  })
  vi.spyOn(Parcel, 'loadRef').mockImplementation(async (id) => new Parcel({ id }))
  vi.spyOn(Parcel, 'getState').mockResolvedValue({})
  const save = vi.spyOn(Parcel, 'patchState')
  function connect(id: number) {
    const ws = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn() })
    ;(grid as any).wss.emit('connection', ws, {})
    ws.emit('message', JSON.stringify({ type: 'subscription', parcelId: id, subscribed: true }))
    return ws
  }
  const writer = connect(42)
  const viewer = connect(42)
  const other = connect(7)
  const readonly = connect(7)
  await vi.advanceTimersByTimeAsync(200)
  for (const ws of [writer, viewer, other]) ws.send.mockClear()
  const ink = Buffer.alloc(4096).toString('base64')
  const preview = (data: string, parcelId = 42, width = 4) => JSON.stringify({ type: 'patch-state', parcelId, patch: { __mop: { ink: data, pose: [1, 2, 3, 0, width, 1], buff: true } } })
  other.emit('message', preview(ink))
  readonly.send.mockClear()
  other.emit('message', preview(ink, 7))
  expect(readonly.send).not.toHaveBeenCalled()
  writer.emit('message', preview(ink + ink))
  writer.emit('message', preview(ink, 42, 5))
  expect(viewer.send).not.toHaveBeenCalled()
  writer.emit('message', preview(ink))
  writer.emit('message', preview(ink))
  expect(viewer.send).toHaveBeenCalledTimes(1)
  expect(JSON.parse(viewer.send.mock.calls[0][0]).patch.__mop).toMatchObject({ ink, buff: true })
  expect(writer.send).not.toHaveBeenCalled()
  expect(other.send).not.toHaveBeenCalled()
  writer.emit('message', preview(''))
  expect(viewer.send).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(2100)
  expect(save).not.toHaveBeenCalled()
})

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
