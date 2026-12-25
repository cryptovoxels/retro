import { createClient } from 'redis'
import { Express, Response } from 'express'
import { watchQuery } from '../../common/helpers/parcel-helper'
import type { LiveShow } from '../../common/helpers/utils'

const CHANNEL = 'radar:updates'
const KEY_PREFIX = 'radar:'
const SYNC_MS = 30_000

const sseClients = new Set<Response>()
const shows = new Map<string, LiveShow>()

function broadcast(data: object) {
  const line = `data: ${JSON.stringify(data)}\n\n`
  sseClients.forEach((res) => {
    try {
      res.write(line)
    } catch {}
  })
}

// Showbox posts a frame every second. Only send the sidebar a change of shows.
export function updateShow({ type, room, parcel, coord }: any) {
  if (type === 'reset') {
    shows.clear()
  } else if (type === 'remove') {
    if (!shows.delete(parcel)) return
  } else {
    if (!coord || !parcel?.id || room !== `parcel-${parcel.id}`) return
    const name = String(parcel.name || parcel.address || `parcel ${parcel.id}`)
    const query = watchQuery(coord, parcel.show, parcel.portrait)
    const prev = shows.get(room)
    if (prev?.name === name && prev.query === query) return
    shows.set(room, { room, name, query })
  }
  broadcast({ type: 'shows', shows: [...shows.values()] })
}

export default async function RadarController(app: Express) {
  let pub: ReturnType<typeof createClient> | null = null
  let redisReady: Promise<void> = Promise.resolve()

  // Track known UUIDs so we can emit synthetic leave on prune
  const knownUuids = new Set<string>()

  async function getSnapshot() {
    if (!pub) return []
    const keys: string[] = []
    let cursor = 0
    do {
      const r = await pub.scan(cursor, { MATCH: `${KEY_PREFIX}*`, COUNT: 100 })
      cursor = r.cursor
      keys.push(...r.keys)
    } while (cursor !== 0)
    if (!keys.length) return []
    const vals = await pub.mGet(keys)
    return keys
      .map((k, i) => {
        try {
          return { uuid: k.slice(KEY_PREFIX.length), ...JSON.parse(vals[i] ?? 'null') }
        } catch {
          return null
        }
      })
      .filter(Boolean)
  }

  function send(res: any, data: object) {
    try {
      res.write(`data: ${JSON.stringify(data)}\n\n`)
    } catch {}
  }

  async function syncPresence() {
    const users = await getSnapshot()
    const live = new Set(users.map((u: any) => u.uuid))
    for (const uuid of knownUuids) {
      if (!live.has(uuid)) {
        knownUuids.delete(uuid)
        broadcast({ type: 'leave', uuid })
      }
    }
    for (const uuid of live) knownUuids.add(uuid)
    broadcast({ type: 'snapshot', users })
  }

  redisReady = (async () => {
    try {
      const client = createClient({ url: process.env.REDIS_URL })
      const sub = client.duplicate()
      // without an error listener a dropped socket throws uncaught and kills the process
      client.on('error', (e) => console.error('radar redis', e?.toString?.() ?? e))
      sub.on('error', (e) => console.error('radar redis sub', e?.toString?.() ?? e))
      await Promise.all([client.connect(), sub.connect()])
      pub = client

      sub.subscribe(CHANNEL, (msg) => {
        try {
          const event = JSON.parse(msg)
          if (event.type === 'move') knownUuids.add(event.uuid)
          else if (event.type === 'leave') knownUuids.delete(event.uuid)
          const line = `data: ${msg}\n\n`
          sseClients.forEach((r) => {
            try {
              r.write(line)
            } catch {}
          })
        } catch {}
      })

      // Heartbeat only SETs redis keys; push snapshots so SSE clients stay in sync
      setInterval(() => {
        syncPresence().catch(() => {})
      }, SYNC_MS)
    } catch (e) {
      console.error('Radar: Redis unavailable, live presence disabled', e)
    }
  })()

  app.get('/api/users/live', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.flushHeaders()

    await redisReady
    const users = await getSnapshot()
    for (const u of users) knownUuids.add(u.uuid)
    send(res, { type: 'snapshot', users, shows: [...shows.values()] })

    sseClients.add(res)
    req.on('close', () => sseClients.delete(res))
  })
}
