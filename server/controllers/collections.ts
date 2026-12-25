import { Express } from 'express'
import { ethers } from 'ethers'
import { PassportStatic } from 'passport'
import factory from '../../common/contracts/collections-factory.json'
import collectibles from '../../common/contracts/collectibles-v2.json'
import { collectionChains, Polygon, validEditions } from '../../common/helpers/chain-helpers'
import cache from '../cache'
import { getTransactionReceipt } from '../lib/ethereum-helpers'
import { createRequestHandlerForQuery } from '../lib/query-helpers'
import { Db, pgp } from '../pg'
import { VoxelsUserRequest } from '../user'

const launched = new ethers.Interface(factory.abi)
const minted = new ethers.Interface(collectibles.abi)

async function receiptEvent(hash: string, wallet: string, chainid: number, address?: string) {
  if (!ethers.isHexString(hash, 32)) return
  const chain = collectionChains[chainid]
  if (!chain) return
  const receipt = await getTransactionReceipt(hash, chainid).catch(() => null)
  if (!receipt) return null
  if (receipt.status === 0) return false
  const contract = (address || chain.factory).toLowerCase()
  if (receipt.status !== 1 || receipt.from.toLowerCase() !== wallet.toLowerCase() || receipt.to?.toLowerCase() !== contract) return
  const iface = address ? minted : launched
  const event = address ? 'TransferSingle' : 'NewCollectionCreated'
  const topic = iface.getEvent(event)!.topicHash
  const log = receipt.logs.find((l: ethers.Log) => l.address.toLowerCase() === contract && l.topics[0] === topic)
  if (log) return iface.decodeEventLog(event, log.data, log.topics)
}

function receiptError(args: unknown) {
  if (args === null) return { success: false, message: 'Waiting for Polygon. Retry to sync.' }
  if (args === false) return { success: false, reverted: true, message: 'Transaction reverted' }
  return { success: false, message: 'Transaction does not match' }
}

export default function (db: Db, passport: PassportStatic, app: Express) {
  app.get('/api/collections', cache('5 seconds'), async (req, res) => {
    if (!req.query) {
      return
    }

    const search = `%${req.query.q || ''}%`
    const sortBy = req.query.sort || 'popular'
    const limit = parseInt(req.query.limit as string) || 15
    const page = parseInt(req.query.page as string) || 0
    const owner = typeof req.query.owner === 'string' ? req.query.owner : null

    let orderBy = 'count(w.id) desc' // default for 'popular'

    if (sortBy === 'newest') {
      orderBy = 'c.created_at desc'
    } else if (sortBy === 'oldest') {
      orderBy = 'c.created_at asc'
    }

    const results = await pgp.any(
      `
        select
          c.id,
          c.name,
          c.description,
          c.image_url,
          c.owner,
          c.address,
          c.slug,
          c.type,
          c.chainid,
          c.settings,
          c.suppressed,
          c.rejected_at,
          c.created_at,
          count(w.id) as total_wearables
        from
          collections c
        left join
          wearables w on w.collection_id = c.id
        where
          c.name ilike $<search>
          ${owner ? 'and lower(c.owner) = lower($<owner>)' : ''}
        group by
          c.id
        order by
          ${orderBy}
        limit
          coalesce($<limit>, 15)
        offset
          $<page> * coalesce($<limit>, 15)
        `,
      {
        search,
        limit,
        page,
        owner,
      },
    )

    res.json({ success: true, collections: results })
  })

  app.get(
    '/api/collections/:id',
    cache('5 seconds'),
    createRequestHandlerForQuery(db, 'collections/get-collection', 'collection', (req) => [req.params.id]),
  )

  app.get(
    '/api/collections/:id/collectibles',
    cache('5 seconds'),
    createRequestHandlerForQuery(db, 'collectibles/get-collectibles-by-collection', 'collectibles', (req) => {
      const limit = parseInt(req.query.limit as string) || 256
      const page = parseInt(req.query.page as string) || 0
      // 256 was the old hard coded limit, so it stays the default and the ceiling
      return [req.params.id, Math.min(Math.max(limit, 1), 256), Math.max(page, 0)]
    }),
  )

  app.post('/api/collections', passport.authenticate('jwt', { session: false }), async (req: VoxelsUserRequest, res) => {
    const wallet = req.user?.wallet
    if (!wallet) {
      res.status(403).json({ success: false, message: 'Not signed in' })
      return
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    if (!name) {
      res.status(400).json({ success: false, message: 'Name required' })
      return
    }

    const chainid = req.body?.chainid ?? Polygon
    if (!Number.isInteger(chainid) || !collectionChains[chainid]) return res.status(400).json({ success: false, message: 'Choose Polygon or Ethereum' })

    const owns = await db.query('sql/owns-minted-parcel', `select 1 from properties where lower(owner)=lower($1) and minted=true limit 1`, [wallet]).catch(() => null)
    if (!owns) return res.status(503).json({ success: false, message: 'Could not check your parcels' })
    if (!owns.rows[0]) {
      res.status(403).json({ success: false, message: 'Need a minted parcel' })
      return
    }

    const desc = typeof req.body?.description === 'string' ? req.body.description.trim() : ''
    try {
      var insertRes = await db.query('sql/create-collection', `insert into collections (name, description, owner, chainid, type) values ($1, $2, $3, $4, 'ERC1155') returning id`, [name, desc, wallet, chainid])
    } catch (e) {
      res.status(500).json({ success: false })
      return
    }

    const id = insertRes.rows[0]?.id
    if (!id) {
      res.status(500).json({ success: false, message: 'Could not create collection' })
      return
    }
    res.json({ success: true, collection_id: id })
  })

  app.put('/api/collections/:id', passport.authenticate('jwt', { session: false }), async (req: VoxelsUserRequest, res) => {
    const wallet = req.user?.wallet
    if (!wallet) {
      res.status(403).json({ success: false, message: 'Not signed in' })
      return
    }

    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) {
      res.status(400).json({ success: false, message: 'Bad id' })
      return
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    if (!name) {
      res.status(400).json({ success: false, message: 'Name required' })
      return
    }
    const desc = typeof req.body?.description === 'string' ? req.body.description.trim() : ''

    const r = await db.query('sql/update-collection-meta', `update collections set name=$1, description=$2 where id=$3 and lower(owner)=lower($4) returning id`, [name, desc, id, wallet])
    if (!r.rows[0]) {
      res.status(403).json({ success: false, message: 'Not owner or missing' })
      return
    }
    res.json({ success: true })
  })

  app.post('/api/collections/:id/deployed', passport.authenticate('jwt', { session: false }), async (req: VoxelsUserRequest, res) => {
    const wallet = req.user?.wallet
    if (!wallet) {
      res.status(403).json({ success: false, message: 'Not signed in' })
      return
    }

    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) {
      res.status(400).json({ success: false, message: 'Bad id' })
      return
    }

    const collection = await db.query('sql/deploy-network', `select chainid from collections where id=$1 and lower(owner)=lower($2) and type='ERC1155'`, [id, wallet]).catch(() => null)
    if (!collection) return res.status(503).json({ success: false, message: 'Could not load collection. Retry to sync.' })
    const chainid = collection.rows[0]?.chainid
    if (!collectionChains[chainid]) return res.status(403).json({ success: false, message: 'Not owner or unsupported collection' })
    const args = await receiptEvent(req.body?.tx, wallet, chainid)
    if (!args || Number(args.collection_id) !== id || args.owner.toLowerCase() !== wallet.toLowerCase() || args.collection === ethers.ZeroAddress) {
      res.status(args === null ? 409 : 400).json(receiptError(args))
      return
    }

    const address = args.collection
    const r = await db
      .query('sql/stamp-collection-address', `update collections set address=$1 where id=$2 and lower(owner)=lower($3) and chainid=$4 and type='ERC1155' and (address is null or lower(address)=lower($1)) returning id`, [
        address,
        id,
        wallet,
        chainid,
      ])
      .catch(() => null)
    if (!r) return res.status(503).json({ success: false, message: 'Could not save deployment. Retry to sync.' })
    if (!r.rows[0]) {
      res.status(403).json({ success: false, message: 'Not owner, missing, or already deployed' })
      return
    }
    res.json({ success: true, address })
  })

  app.post('/api/wearables/:uuid/minted', passport.authenticate('jwt', { session: false }), async (req: VoxelsUserRequest, res) => {
    const wallet = req.user?.wallet
    if (!wallet) {
      res.status(403).json({ success: false, message: 'Not signed in' })
      return
    }

    const uuid = req.params.uuid

    const row = await db
      .query(
        'sql/get-wearable-for-mint',
        `
      select w.collection_id, w.author, c.owner as collection_owner, c.address, c.chainid, c.type
      from wearables w
      join collections c on c.id = w.collection_id
      where w.id=$1
      limit 1
      `,
        [uuid],
      )
      .catch(() => null)
    if (!row) return res.status(503).json({ success: false, message: 'Could not load wearable. Retry to sync.' })
    const w = row.rows[0]
    if (!w) {
      res.status(404).json({ success: false, message: 'Not found' })
      return
    }
    if (!w.address || !collectionChains[w.chainid] || w.type !== 'ERC1155') {
      res.status(400).json({ success: false, message: 'Expected a deployed ERC1155 collection on Polygon or Ethereum' })
      return
    }
    const allowed = (typeof w.author === 'string' && w.author.toLowerCase() === wallet.toLowerCase()) || (typeof w.collection_owner === 'string' && w.collection_owner.toLowerCase() === wallet.toLowerCase())
    if (!allowed) {
      res.status(403).json({ success: false, message: 'Not author or owner' })
      return
    }

    const args = await receiptEvent(req.body?.tx, wallet, w.chainid, w.address)
    const tokenId = Number(args && args.id)
    const issues = Number(args && args.value)
    if (!args || args.from !== ethers.ZeroAddress || args.to.toLowerCase() !== wallet.toLowerCase() || tokenId > 2147483647 || !validEditions(issues)) {
      res.status(args === null ? 409 : 400).json(receiptError(args))
      return
    }

    const saved = await pgp
      .tx(async (t) => {
        // A retry can repeat the same mint, but two drafts can't share a token.
        await t.one('select pg_advisory_xact_lock($1, $2)', [w.collection_id, tokenId])
        return t.oneOrNone(
          `update wearables set token_id=$1, issues=$2, updated_at=now()
         where id=$3 and collection_id=$4 and (token_id is null or token_id=$1)
         and not exists (select 1 from wearables where collection_id=$4 and token_id=$1 and id<>$3)
         returning id`,
          [tokenId, issues, uuid, w.collection_id],
        )
      })
      .catch(() => undefined)
    if (saved === undefined) return res.status(503).json({ success: false, message: 'Could not save mint. Retry to sync.' })
    if (!saved) {
      res.status(409).json({ success: false, message: 'Wearable or token already minted' })
      return
    }
    res.json({ success: true, token_id: tokenId, issues })
  })
}
