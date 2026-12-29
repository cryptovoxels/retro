import { afterEach, expect, it, vi } from 'vitest'
import { getTransactionReceipt } from '../lib/ethereum-helpers'
import { polygonAlchemy } from '../lib/utils'

vi.mock('../lib/utils', () => ({ polygonAlchemy: { getTransactionReceipt: vi.fn() } }))

const hash = '0x' + 'ab'.repeat(32)
const receipt = { transactionHash: hash, blockHash: '0x' + 'cd'.repeat(32), status: '0x1', logs: [{ address: 'contract', data: '0x01', topics: ['mint'] }] }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('syncs a delayed Polygon receipt when both backups agree', async () => {
  vi.useFakeTimers()
  vi.mocked(polygonAlchemy.getTransactionReceipt).mockReturnValueOnce(new Promise(() => {}))
  const lookup = vi.fn(async () => Response.json({ result: receipt }))
  vi.stubGlobal('fetch', lookup)
  const pending = getTransactionReceipt(hash, 137)
  await vi.advanceTimersByTimeAsync(4000)
  expect(await pending).toMatchObject({ status: 1, logs: receipt.logs })
  expect(lookup).toHaveBeenCalledTimes(2)
})

it.each([{ logs: [] }, { blockHash: hash }, { transactionHash: receipt.blockHash }, { status: '0x0' }])('rejects a conflicting Polygon receipt %o', async (change) => {
  vi.mocked(polygonAlchemy.getTransactionReceipt).mockRejectedValueOnce(new Error('unavailable'))
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ result: receipt }))
      .mockResolvedValueOnce(Response.json({ result: { ...receipt, ...change } })),
  )
  expect(await getTransactionReceipt(hash, 137)).toBeNull()
})
