import { createHash, randomBytes, randomInt } from 'node:crypto'
import type { Express, RequestHandler, Response } from 'express'
import rateLimit from 'express-rate-limit'
import type { PassportStatic } from 'passport'
import { getUserInfo } from '../handlers/sign-in'
import type { Db } from '../pg'
import type { VoxelsUserRequest } from '../user'
import cache from '../cache'

function deviceLabel(ua: string) {
  if (/quest|oculus/i.test(ua)) return 'Meta Quest'
  if (/iphone|ipad/i.test(ua)) return /ipad/i.test(ua) ? 'iPad' : 'iPhone'
  if (/android/i.test(ua)) return 'Android'
  if (/windows/i.test(ua)) return 'Windows PC'
  if (/macintosh/i.test(ua)) return 'Mac'
  return 'Web browser'
}

function digest(secret: string) {
  return createHash('sha256').update(secret).digest('hex')
}

function expired(res: Response) {
  return res.status(410).json({ error: 'Code expired or already used. Get a new code on the other device.' })
}

export default function DevicesController(db: Db, passport: PassportStatic, app: Express) {
  const jwt = passport.authenticate('jwt', { session: false })
  const limit = rateLimit({ windowMs: 60_000, max: 12, message: { error: 'Too many attempts. Try again in a minute.' } })
  const poll = rateLimit({ windowMs: 60_000, max: 120 })
  const handle =
    (fn: (req: VoxelsUserRequest, res: Response) => Promise<unknown>): RequestHandler =>
    (req, res, next) => {
      const site = req.get('sec-fetch-site')
      if ((site && site !== 'same-origin') || (req.method === 'POST' && !req.is('application/json')) || (req as VoxelsUserRequest).user?.guest_pass) {
        return res.sendStatus(403)
      }
      fn(req, res).catch(next)
    }

  app.post(
    '/api/devices/start',
    limit,
    handle(async (req, res) => {
      const secret = randomBytes(32).toString('hex')
      const label = deviceLabel(req.get('user-agent') || '')
      await db.query('devices/expire', 'DELETE FROM device_sessions WHERE expires_at <= now()')
      for (let i = 0; i < 3; i++) {
        const code = String(randomInt(100000, 1000000))
        const result = await db.query('devices/start', 'INSERT INTO device_sessions (code, secret, label) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id', [code, digest(secret), label])
        if (result.rowCount) return res.json({ code, secret })
      }
      res.sendStatus(503)
    }),
  )

  // Only the requesting browser knows the secret. The QR and the approving device see the code.
  app.post(
    '/api/devices/claim',
    poll,
    handle(async (req, res) => {
      const { secret } = req.body
      if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) return expired(res)
      const key = digest(secret)
      if (req.body.cancel === true) {
        await db.query('devices/cancel', 'DELETE FROM device_sessions WHERE secret = $1', [key])
        return res.json({ success: true })
      }
      const pending = await db.query('devices/poll', 'SELECT owner FROM device_sessions WHERE secret = $1 AND expires_at > now()', [key])
      if (!pending.rowCount) return expired(res)
      if (!pending.rows[0].owner) return res.json({ pending: true })
      const result = await db.query(
        'devices/claim',
        `UPDATE device_sessions SET code = NULL, secret = NULL, paired_at = now(), expires_at = now() + interval '61 days'
      WHERE secret = $1 AND expires_at > now() AND owner IS NOT NULL RETURNING id, owner, wallet`,
        [key],
      )
      const session = result.rows[0]
      if (!session) return expired(res)
      const { id, owner, wallet } = session
      const login = await getUserInfo(res, wallet, { rememberSignIn: true, device: id, account: owner === wallet ? undefined : owner })
      res.json(login)
    }),
  )

  app.post(
    '/api/devices/check',
    jwt,
    limit,
    handle(async (req, res) => {
      const { code } = req.body
      if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return expired(res)
      const result = await db.query('devices/check', 'SELECT id, label FROM device_sessions WHERE code = $1 AND owner IS NULL AND expires_at > now()', [code])
      if (!result.rowCount) return expired(res)
      res.json(result.rows[0])
    }),
  )

  app.post(
    '/api/devices/approve',
    jwt,
    limit,
    handle(async (req, res) => {
      const { code, id, allow, wallet } = req.body
      const user = req.user!
      if (!user.wallet || user.wallet.toLowerCase() !== wallet || typeof allow !== 'boolean') return res.sendStatus(403)
      if (typeof code !== 'string' || typeof id !== 'string') return expired(res)
      const match = 'WHERE code = $1 AND id::text = $2 AND owner IS NULL AND expires_at > now()'
      const result = allow
        ? await db.query('devices/approve', 'UPDATE device_sessions SET owner = $3, wallet = $4 ' + match, [code, id, (user.account || wallet).toLowerCase(), wallet])
        : await db.query('devices/deny', 'DELETE FROM device_sessions ' + match, [code, id])
      if (!result.rowCount) return expired(res)
      res.json({ success: true })
    }),
  )

  app.get(
    '/api/devices',
    cache(false),
    jwt,
    handle(async (req, res) => {
      const user = req.user!
      const result = await db.query('devices/list', 'SELECT id, label, paired_at FROM device_sessions WHERE owner = $1 AND expires_at > now() ORDER BY paired_at DESC', [(user.account || user.wallet)?.toLowerCase()])
      res.json({ devices: result.rows, current: user.device })
    }),
  )

  app.delete(
    '/api/devices/:id',
    jwt,
    handle(async (req, res) => {
      const user = req.user!
      await db.query('devices/revoke', 'DELETE FROM device_sessions WHERE owner = $1 AND id::text = $2', [(user.account || user.wallet)?.toLowerCase(), req.params.id])
      res.json({ success: true })
    }),
  )
}
