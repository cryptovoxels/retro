import { Wallet } from 'ethers'
import { afterEach, expect, it, vi } from 'vitest'
import GridShard from '../grid/GridShard'
import { mapFromPgNotificationArgs, mapToPgNotificationArgs } from '../grid/impl/PgGridClusterMessageBroker'
import Parcel from '../parcel'

vi.mock('../pg', () => ({ default: { query: vi.fn().mockResolvedValue({ rows: [] }) } }))
vi.mock('../auth-parcel', () => ({}))
vi.mock('../islands', () => ({}))

const signer = Wallet.createRandom()
const wallet = signer.address.toLowerCase()
const message = 'Sign Guestbook for Parcel 42\n\nWelcome!'
const book = { uuid: 'book', type: 'guest-book', signature_text: 'Welcome!' }
const saved = { revision: 3, signatures: {} }
const update = vi.spyOn(Parcel, 'updateBook').mockResolvedValue(saved)
const publish = vi.fn()
const auth = vi.fn()
const read = vi.fn()
const client = { id: 'sender', user: { wallet }, send: vi.fn(), close: vi.fn() }

async function submit(value: any, user: any = client.user) {
  const shard = new GridShard(
    async () => ({ id: 42 }) as any,
    async () => book,
    read,
    publish,
    auth,
  )
  shard.addClient({ ...client, user })
  shard.handleClientMessage(client as any, { type: 'patch-state', parcelId: 42, patch: { book: value } })
  await new Promise((resolve) => setImmediate(resolve))
  return shard
}

afterEach(() => {
  vi.clearAllMocks()
})

it('never lets visitors replace or clear a book, even through the old state format', async () => {
  await submit({ reset: true }, null)
  await submit({ reset: true }, { wallet, suspended: { reason: 'test' } })
  for (const role of [false, 'Sandbox', 'Suburb', 'Moderator']) {
    auth.mockResolvedValue(role)
    await submit({ reset: true })
  }
  await submit({ signatures: {} })
  await submit(null)
  expect(update).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
  expect(client.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'patch-error' }))
})

it.each(['Owner', 'Collaborator'])('allows %s to reset the book explicitly', async (role) => {
  auth.mockResolvedValue(role)
  await submit({ reset: true })
  expect(update).toHaveBeenCalledWith(42, 'book', null)
})

it('merges only the authenticated signature, ignoring stale entries in older clients', async () => {
  const signature = await signer.signMessage(message)
  await submit({ signature }, { wallet: Wallet.createRandom().address })
  await submit({ signature: await signer.signMessage('old message') })
  await submit({ signature: 'broken' })
  expect(update).not.toHaveBeenCalled()
  await submit({ signatures: { [wallet]: signature, stale: 'old' } })
  expect(update).toHaveBeenCalledWith(42, 'book', { [wallet]: signature })
  expect(client.send).toHaveBeenLastCalledWith({ type: 'patch-state', parcelId: 42, patch: { book: saved } })
})

it('keeps large books out of NOTIFY and refreshes readers from the saved state', async () => {
  const shard = await submit({ signature: await signer.signMessage(message) })
  const [channel, data] = mapToPgNotificationArgs(publish.mock.calls[0][0])
  expect(data).toEqual({ parcelId: 42, uuid: 'book', sender: 'sender' })
  const reader = { id: 'reader', user: null, send: vi.fn(), close: vi.fn() }
  shard.addClient(reader)
  shard.handleClientMessage(reader, { type: 'subscription', parcelId: 42, subscribed: true })
  await new Promise((resolve) => setImmediate(resolve))
  const large = { signatures: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [i, 'x'.repeat(132)])) }
  read.mockResolvedValue({ book: large, other: {} })
  shard.handleShardMessage(mapFromPgNotificationArgs(channel, data)!)
  await new Promise((resolve) => setImmediate(resolve))
  expect(reader.send).toHaveBeenLastCalledWith({ type: 'patch-state', parcelId: 42, patch: { book: large } })
})
