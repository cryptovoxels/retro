import express from 'express'
import type { AddressInfo } from 'node:net'
import { expect, it, vi } from 'vitest'
import { validDevice, watchDevice } from '../../common/device'
import DevicesController from '../controllers/devices'
import { getUserInfo } from '../handlers/sign-in'

vi.mock('../handlers/sign-in', () => ({ getUserInfo: vi.fn().mockResolvedValue({ token: 'paired' }) }))

it('issues a separate session only to the requesting device after approval', async () => {
  const query = vi.fn()
  const app = express()
  app.use(express.json())
  DevicesController({ query } as any, { authenticate: () => (_req: any, res: any) => res.sendStatus(401) } as any, app)
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const post = (path: string, body: any) =>
    fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/devices/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  try {
    query.mockResolvedValueOnce({}).mockResolvedValueOnce({ rowCount: 1 })
    const { code, secret } = await (await post('start', {})).json()
    expect(code).toMatch(/^[0-9]{6}$/)
    expect(secret).toMatch(/^[a-f0-9]{64}$/)
    expect(query.mock.calls[1][2]).not.toContain(secret)
    expect((await post('approve', { code, allow: true })).status).toBe(401)
    expect((await post('claim', { secret: code })).status).toBe(410)
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ owner: null }] })
    expect(await (await post('claim', { secret })).json()).toEqual({ pending: true })
    expect(getUserInfo).not.toHaveBeenCalled()
    const device = { owner: 'base', wallet: 'linked', id: 'quest' }
    query.mockResolvedValue({ rowCount: 1, rows: [device] })
    expect(await (await post('claim', { secret })).json()).toEqual({ token: 'paired' })
    expect(getUserInfo).toHaveBeenCalledWith(expect.anything(), 'linked', { rememberSignIn: true, account: 'base', device: 'quest' })
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] })
    expect((await post('claim', { secret })).status).toBe(410)
    expect(getUserInfo).toHaveBeenCalledTimes(1)
  } finally {
    server.close()
  }
})

it('checks the base account after switching wallets and closes a revoked socket', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) }
  expect(await validDevice(db, { wallet: 'regular' })).toBe(true)
  expect(db.query).not.toHaveBeenCalled()
  const close = vi.fn()
  vi.useFakeTimers()
  const stop = watchDevice(db, { device: 'quest', account: 'base', wallet: 'linked' }, close)
  try {
    await vi.advanceTimersByTimeAsync(15000)
    expect(db.query.mock.calls[0][2]).toEqual(['quest', 'base'])
    expect(close).toHaveBeenCalledOnce()
  } finally {
    stop()
    vi.useRealTimers()
  }
})
