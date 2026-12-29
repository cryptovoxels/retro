import type { Express, Request, RequestHandler } from 'express'
import type { PassportStatic } from 'passport'
import { FetchRequest, JsonRpcProvider, getAddress } from 'ethers'
import { availability, checkLook, inventory, Listing, Look, verifyListing } from '../../common/looks'
import { costumeParts } from '../../common/messages/costumes'
import type { Db } from '../pg'
import type { VoxelsUser } from '../user'

const wallet = (req: Request) => getAddress((req.user as VoxelsUser).wallet!)
const now = () => Math.floor(Date.now() / 1000)

function polygon(url: string) {
  const request = new FetchRequest(url)
  request.timeout = 6000
  return new JsonRpcProvider(request, 137, { staticNetwork: true, cacheTimeout: -1 })
}
const networks = ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'].map(polygon)

class Problem extends Error {}
class Overlap extends Problem {
  constructor(public hash: string) {
    super('Some pieces are already in another listing. End that listing before offering this look.')
  }
}
function endpoint(handle: (req: Request) => Promise<object>): RequestHandler {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store')
    try {
      res.json({ success: true, ...(await handle(req)) })
    } catch (e: any) {
      if (e instanceof Overlap) {
        res.status(409).json({ success: false, message: e.message, hash: e.hash })
        return
      }
      const message = e instanceof Problem ? e.message : e.code === '23505' ? 'This costume already has a listing.' : 'Could not verify this look. Please retry.'
      res.status(e instanceof Problem ? 400 : 503).json({ success: false, message })
    }
  }
}

export default function LooksController(db: Db, passport: PassportStatic, app: Express, providers = networks) {
  const auth = passport.authenticate('jwt', { session: false })
  async function read<T>(fn: (p: JsonRpcProvider) => Promise<T>) {
    for (const p of providers) {
      try {
        return await fn(p)
      } catch {}
    }
    throw Error('Polygon unavailable')
  }

  async function snapshot(id: number, seller: string): Promise<Look> {
    const {
      rows: [costume],
    } = await db.query('looks/costume', 'SELECT id,name,skin,default_color,attachments FROM costumes WHERE id=$1 AND lower(wallet)=lower($2)', [id, seller])
    if (!costume) throw new Problem('Choose a costume you own.')
    costume.attachments = costumeParts(costume.attachments)
    const ids = [...new Set(costume.attachments.map((p: any) => p.wid))]
    const { rows } = await db.query(
      'looks/pieces',
      `
      SELECT w.id AS wid,w.name,w.token_id AS "tokenId",c.id AS collection,c.name AS label,c.address AS token
      FROM wearables w JOIN collections c ON c.id=w.collection_id
      WHERE w.id=ANY($1::uuid[]) AND w.token_id IS NOT NULL AND c.chainid=137 AND c.type='ERC1155'
        AND lower(c.owner)=lower($2) AND c.address IS NOT NULL AND NOT c.suppressed AND NOT w.suppressed
        AND c.rejected_at IS NULL AND w.rejected_at IS NULL ORDER BY w.token_id`,
      [ids, seller],
    )
    if (!rows.length || rows.length !== ids.length || rows.some((r) => r.collection !== rows[0].collection)) throw new Problem('Use minted pieces from one Polygon collection you own.')
    const { collection, label, token } = rows[0]
    const look = { costume, seller, collection, label, token, items: rows.map(({ wid, name, tokenId }) => ({ wid, name, tokenId })) }
    try {
      checkLook(look)
    } catch (e: any) {
      throw new Problem(e.message)
    }
    return look
  }

  async function checkStock(look: Look, hash = '', client?: import('pg').PoolClient) {
    const { rows } = await db.query(
      'looks/overlap',
      `
      SELECT hash FROM costume_listings
      WHERE lower(seller)=lower($1) AND NOT closed AND expires>now() AND hash<>$2
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(listing->'items') item WHERE item->>'wid'=ANY($3::text[]))
      LIMIT 1`,
      [look.seller, hash, look.items.map((i) => i.wid)],
      client,
    )
    if (rows.length) throw new Overlap(rows[0].hash)
  }

  async function find(hash: string): Promise<Listing> {
    const { rows } = await db.query('looks/find', 'SELECT listing FROM costume_listings WHERE hash=$1', [hash])
    if (!rows.length) throw new Problem('Look not found.')
    return rows[0].listing
  }

  app.get(
    '/api/looks',
    endpoint(async (req) => {
      const { wid, collection, costume, worn, offset } = req.query
      const { rows } = await db.query(
        'looks/browse',
        `
      SELECT hash,listing->'costume'->>'name' AS name,listing->>'label' AS label,listing->>'price' AS price,
        jsonb_array_length(listing->'items') AS pieces
      FROM costume_listings WHERE NOT closed AND expires>now()
        AND ($1::text IS NULL OR listing->'items' @> jsonb_build_array(jsonb_build_object('wid',$1::text)))
        AND ($2::text IS NULL OR listing->>'collection'=$2)
        AND ($3::integer IS NULL OR costume_id=$3)
        AND ($5::integer IS NULL OR costume_id=$5 OR hash=(SELECT look_hash FROM costumes WHERE id=$5))
      ORDER BY (listing->>'start')::bigint DESC,hash LIMIT 50 OFFSET $4`,
        [wid || null, collection || null, costume || null, Math.max(0, parseInt(String(offset), 10) || 0), worn || null],
      )
      return { looks: rows }
    }),
  )

  app.get(
    '/api/looks/draft/:id',
    auth,
    endpoint(async (req) => {
      const look = await snapshot(Number(req.params.id), wallet(req))
      await checkStock(look)
      const { sets } = await read((p) => inventory(look, look.seller, p))
      return { look, sets }
    }),
  )

  app.post(
    '/api/looks',
    auth,
    endpoint(async (req) => {
      const { id, price, quantity, start, end, counter, signature } = req.body
      const seller = wallet(req)
      const look = await snapshot(id, seller)
      const listing: Listing = { ...look, price, quantity, start, end, counter, signature, hash: '' }
      if (start > now() || end <= now() || typeof signature !== 'string' || signature.length !== 132) throw new Problem('Check the listing dates and signature.')
      try {
        listing.hash = verifyListing(listing)
      } catch {
        throw new Problem('The saved fit or listing changed. Review it again.')
      }
      const state = await read((p) => availability(listing, p))
      if (state.remaining !== quantity) throw new Problem('Check your available sets and collection approval.')
      // Serialize competing signatures from the same seller. Keep Polygon calls outside the lock.
      const client = await db.connect()
      try {
        await client.query('BEGIN')
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [seller.toLowerCase()])
        await checkStock(look, listing.hash, client)
        await client.query('UPDATE costume_listings SET closed=true WHERE costume_id=$1 AND expires<=now() AND NOT closed', [id])
        await client.query(
          `INSERT INTO costume_listings(hash,costume_id,seller,listing,expires)
          VALUES($1,$2,$3,$4,to_timestamp($5)) ON CONFLICT(hash) DO NOTHING`,
          [listing.hash, id, seller, JSON.stringify(listing), end],
        )
        await client.query('COMMIT')
      } catch (e) {
        await client.query('ROLLBACK')
        throw e
      } finally {
        client.release()
      }
      return { hash: listing.hash }
    }),
  )

  app.get(
    '/api/looks/:hash',
    endpoint(async (req) => {
      const listing = await find(req.params.hash)
      const buyer = req.query.wallet ? getAddress(String(req.query.wallet)) : null
      const [state, stock] = await read((p) => Promise.all([availability(listing, p), buyer ? inventory(listing, buyer, p) : null]))
      if (state.closed) await db.query('looks/close', 'UPDATE costume_listings SET closed=true WHERE hash=$1 AND NOT closed', [listing.hash])
      return { listing, ...state, owned: stock?.owned ?? 0 }
    }),
  )

  app.post(
    '/api/looks/:hash/save',
    auth,
    endpoint(async (req) => {
      const listing = await find(req.params.hash)
      const buyer = wallet(req)
      const { sets } = await read((p) => inventory(listing, buyer, p))
      if (!sets) throw new Problem('Waiting for all pieces in your wallet. Retry sync without paying again.')
      const c = listing.costume
      const { rows } = await db.query(
        'looks/save',
        `
      INSERT INTO costumes(wallet,name,attachments,skin,default_color,look_hash)
        VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(lower(wallet),look_hash) WHERE look_hash IS NOT NULL
        DO UPDATE SET look_hash=excluded.look_hash
        RETURNING id,name,attachments,skin,default_color,wallet`,
        [buyer.toLowerCase(), c.name, JSON.stringify(c.attachments), c.skin, c.default_color, listing.hash],
      )
      return { costume: rows[0] }
    }),
  )
}
