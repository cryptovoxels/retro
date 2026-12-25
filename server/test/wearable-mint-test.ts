import { ethers } from 'ethers'
import { expect, it, vi } from 'vitest'
import collectibles from '../../common/contracts/collectibles-v2.json'
import collections from '../controllers/collections'
import { getTransactionReceipt } from '../lib/ethereum-helpers'
import { pgp } from '../pg'

vi.mock('../lib/ethereum-helpers', () => ({ getTransactionReceipt: vi.fn() }))
vi.mock('../pg', () => ({ pgp: { tx: vi.fn() } }))

it.each([137, 1])('verifies the receipt on the collection network %i and takes the edition count from the receipt', async (chainid) => {
  vi.clearAllMocks()
  const wallet = '0x' + 'aa'.repeat(20)
  const address = '0x' + 'bb'.repeat(20)
  const tx = '0x' + 'cc'.repeat(32)
  const rows = [{ collection_id: 3, collection_owner: wallet, address, type: 'ERC1155', chainid }]
  const app = { get: vi.fn(), put: vi.fn(), post: vi.fn() }
  collections({ query: async () => ({ rows }) } as any, { authenticate: vi.fn() } as any, app as any)
  const mint = app.post.mock.calls.find(([path]) => path === '/api/wearables/:uuid/minted')![2]
  const req = { user: { wallet }, params: { uuid: 'hat' }, body: { tx, token_id: 99, issues: 9, chainid: chainid === 1 ? 137 : 1 } }
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
  const iface = new ethers.Interface(collectibles.abi)
  const transfer = (issues: number) => iface.encodeEventLog(iface.getEvent('TransferSingle')!, [wallet, ethers.ZeroAddress, wallet, 7, issues])
  const event = transfer(1_000_000)
  const receipt = { status: 1, from: wallet, to: address, logs: [{ address, ...event }] }
  vi.mocked(getTransactionReceipt).mockResolvedValueOnce({ ...receipt, logs: [{ address, ...transfer(1_000_001) }] })
  await mint(req, res)
  expect(res.status).toHaveBeenLastCalledWith(400)
  vi.mocked(getTransactionReceipt)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...receipt, from: address })
    .mockResolvedValueOnce({ ...receipt, logs: [{ address: wallet, ...event }] })
    .mockResolvedValueOnce(receipt)
  for (const code of [409, 400, 400]) {
    await mint(req, res)
    expect(res.status).toHaveBeenLastCalledWith(code)
  }
  expect(pgp.tx).not.toHaveBeenCalled()
  vi.mocked(pgp.tx).mockResolvedValue({ id: 'hat' })
  await mint(req, res)
  expect(getTransactionReceipt).toHaveBeenLastCalledWith(tx, chainid)
  expect(res.json).toHaveBeenLastCalledWith({ success: true, token_id: 7, issues: 1_000_000 })
})
