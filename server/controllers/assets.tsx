import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'
import { Express, Response } from 'express'
import { RateLimitInfo } from 'express-rate-limit'
import { toJsonSchema } from 'io-ts-to-json-schema'
import multer from 'multer'
import { PassportStatic } from 'passport'
import path from 'path'
import { v7 as uuid, validate as isValidUUID } from 'uuid'
import { FeatureRecord } from '../../common/messages/feature'
import Scope from '../../common/scope'
import type { FeatureTemplate } from '../../src/features/_metadata'
import JsonData from '../../web/src/components/json-data'
import cache from '../cache'
import { addAssetToLibrary, removeAssetFromLibrary, updateAssetFromLibrary } from '../handlers/asset-library-handler'
import renderComponent from '../handlers/render-component'
import { isAdmin } from '../lib/helpers'
import log from '../lib/logger'
import { createRequestHandlerForQuery, queryAndCallback } from '../lib/query-helpers'
import { parseQueryInt } from '../lib/query-parsing-helpers'
import LibraryAsset from '../library-asset'
import { Db, pgp } from '../pg'
import { VoxelsUserRequest } from '../user'
import { defaultBone, WearableCategory } from '../../web/types'
import { BoneNames, Fit, wearableFit } from '../../common/messages/costumes'
import { validVox } from '../../common/vox-import/utils'

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
})

export default function AssetLibraryController(db: Db, passport: PassportStatic, app: Express) {
  const Bucket = 'voxels-ugc'
  const s3 = new S3Client({
    region: 'syd1',
    endpoint: 'https://syd1.digitaloceanspaces.com',
    credentials: { accessKeyId: process.env.UGC_ACCESS || '', secretAccessKey: process.env.UGC_SECRET || '' },
  })

  app.post('/api/assets/upload', passport.authenticate('jwt', { session: false }), (req: VoxelsUserRequest, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (err) return res.status(400).json({ success: false, error: err.code === 'LIMIT_FILE_SIZE' ? 'File exceeds 10 MB' : 'Invalid upload' })
      uploadAsset(req, res).catch(next)
    })
  })

  async function uploadAsset(req: VoxelsUserRequest, res: Response) {
    const fail = (error: string, status = 400) => res.status(status).json({ success: false, error })
    const wallet = req.user?.wallet
    if (!wallet) return fail('Not signed in', 403)
    const collectionId = Number(req.body.collection_id)
    const existing = req.body.asset_id
    if (req.body.collection_id != null || existing) {
      if (!Number.isSafeInteger(collectionId) || collectionId < 1) return fail('Invalid collection')
      const owned = await db.query('sql/owns-collection', 'select id from collections where id=$1 and lower(owner)=lower($2)', [collectionId, wallet])
      if (!owned.rows.length) return fail('Not collection owner', 403)
    }

    const id = existing || uuid()
    let name = req.file?.originalname
    let data = req.file?.buffer
    let content: any
    if (existing) {
      if (!isValidUUID(existing) || data) return fail('Choose one asset')
      const asset = await pgp.oneOrNone('select name, content from asset_library where id=$1 and lower(author)=lower($2)', [id, wallet])
      const model = asset?.content?.[0]
      const prefix = `https://ugc.voxels.com/${wallet}/${id}/`
      if (model?.type !== 'vox-model' || !model.url?.toLowerCase().startsWith(prefix.toLowerCase())) return fail('Choose one of your uploaded .vox assets')
      const Key = decodeURIComponent(model.url.slice('https://ugc.voxels.com/'.length))
      const object = await s3.send(new GetObjectCommand({ Bucket, Key }))
      if (!object.Body || (object.ContentLength || 0) > 10 * 1024 * 1024) return fail('Could not read asset')
      data = Buffer.from(await object.Body.transformToByteArray())
      name = asset.name
      content = asset.content
    }
    if (!data || !name) return fail('No file uploaded')
    const ext = path.extname(name)
    const vox = existing || ext.toLowerCase() === '.vox'
    if (!vox && (collectionId || ext.toLowerCase() !== '.png')) return fail('Choose a .vox file')
    if (vox && !validVox(data.buffer.slice(data.byteOffset, data.byteOffset + data.length) as ArrayBuffer, !!collectionId)) return fail(collectionId ? 'Use one .vox model with width + height + depth at most 96' : 'Invalid .vox model')

    let fit: Fit | undefined
    if (collectionId && req.body.default_settings != null) {
      try {
        fit = wearableFit(JSON.parse(req.body.default_settings))
      } catch {
        return fail('Invalid wearable fit')
      }
      if (!fit || !BoneNames.includes(req.body.default_bone)) return fail('Invalid wearable fit')
    }

    const hash = collectionId && createHash('sha1').update(data).digest('hex')
    const duplicate = 'This wearable has already been submitted (same Vox model)'
    const lookup = 'select 1 from wearables where hash=$1 limit 1'
    if (hash && (await pgp.oneOrNone(lookup, [hash]))) return fail(duplicate)

    const Key = `${wallet}/${id}/${name}`
    if (!existing) {
      if (!process.env.UGC_SECRET) return fail('Asset storage unavailable', 503)
      const url = `https://ugc.voxels.com/${wallet}/${id}/${encodeURIComponent(name)}`
      content = [{ type: vox ? 'vox-model' : 'image', url }]
      await s3.send(new PutObjectCommand({ Bucket, Key, Body: data, ContentType: vox ? 'application/octet-stream' : 'image/png', ACL: 'public-read' }))
    }

    let wearable: any = false
    try {
      wearable = await pgp.tx(async (t) => {
        if (hash) {
          // Two simultaneous uploads can both pass the check before storage.
          await t.one('select pg_advisory_xact_lock(hashtext($1))', [hash])
          if (await t.oneOrNone(lookup, [hash])) return false
        }
        if (!existing) {
          await t.none('insert into asset_library (id, name, author, content) values ($1, left($2, 50), $3, $4)', [id, name, wallet, JSON.stringify(content)])
        }
        if (!hash) return
        const category = Object.values(WearableCategory).includes(req.body.category) ? req.body.category : WearableCategory.Accessory
        const bone = BoneNames.includes(req.body.default_bone) ? req.body.default_bone : defaultBone({ category }).toLowerCase()
        return t.one(
          `insert into wearables (name, description, author, data, collection_id, category, default_bone, hash, default_settings)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id, name, description, collection_id`,
          [req.body.name?.trim?.() || path.basename(name!, ext) || name, req.body.description?.trim?.() || '', wallet, data, collectionId, category, bone, hash, fit ?? null],
        )
      })
    } finally {
      if (!existing && wearable === false) await s3.send(new DeleteObjectCommand({ Bucket, Key }))
    }
    if (wearable === false) return fail(duplicate)
    return res.json({ success: true, asset: { id, name, author: wallet, content }, wearable })
  }

  const conditions = (scope: Scope) => {
    const conditions = []

    // Only display vox model assets for now
    conditions.push(`a.content::jsonb @> '[{"type": "vox-model"}]'`)

    if (scope.query) {
      // we should get a vector column in here my bro
      conditions.push(`(a.name ILIKE '%' || $<scope.query> || '%' OR a.description ILIKE '%' || $<scope.query> || '%')`)
    }

    if (scope.author) {
      conditions.push(`a.author = $<scope.author>`)
    }

    return conditions.length > 0 ? conditions.join(' AND ') : 'true'
  }

  const sorting = (scope: Scope) => {
    var term = 'a.id'

    if (scope.sort == 'name') {
      term = 'a.name'
    }
    if (scope.sort == 'created_at') {
      term = 'a.created_at'
    }
    if (scope.sort == 'views') {
      term = 'a.views'
    }

    return `${term} ${scope.reverse ? 'DESC' : 'ASC'}`
  }

  app.get('/api/assets', async (req, res) => {
    const scope = Scope.parse('/api/assets', req.query)

    const sql = `
      select 
        *
      from
        asset_library a
      where
        ${conditions(scope)}
      order by
        ${sorting(scope)}
      limit
        $<scope.limit>
      offset
        $<scope.offset>
    `

    const assets = await pgp.manyOrNone(sql, { scope })
    res.json({ success: true, assets })
  })

  app.delete('/api/assets/:uuid', passport.authenticate('jwt', { session: false }), async (req: VoxelsUserRequest, res, next) => {
    const id = req.params.uuid

    try {
      await db.query('sql/delete-asset', `delete from asset_library where id = $1 and author ILIKE $2`, [id, req.user!.wallet!])
    } catch (e) {
      next(e)
      return
    }

    res.json({ success: true })
  })

  app.get('/api/assets/categories', cache('1 minute'), async (req, res) => {
    let result = await db.query('sql/asset-library/get-categories', `select distinct category from asset_library`)

    res.json({ success: true, categories: result.rows.map((r: any) => r.category) })
  })

  app.get('/api/assets/schema', cache('1 minute'), async (req, res) => {
    const schema = toJsonSchema(FeatureRecord)
    res.json({ success: true, schema })
  })

  app.put('/api/assets/:uuid', passport.authenticate('jwt', { session: false }), async (req: VoxelsUserRequest, res, next) => {
    const id = req.params.uuid
    const wallet = req.user!.wallet

    const asset = await pgp.oneOrNone('select * from asset_library where id = $<id>', { id })

    if (!asset) {
      return res.status(404).send({ error: 'Not found' })
    }

    if (isAdmin(req) || asset.author === wallet) {
      // ok
    } else {
      return res.status(403).send({ error: 'Forbidden' })
    }

    const params = Object.assign({}, asset, req.body)
    const content = JSON.stringify(params.content)

    try {
      await pgp.none(
        `
        update
          asset_library
        set
          name = $<params.name>,
          description = $<params.description>,
          category = $<params.category>,
          content = $<content>::json,
          updated_at = now()
        where
          id = $<id>
      `,
        { params, content, id },
      )

      console.log(req.body)
      console.log('Updated asset', params, content, id)
    } catch (e) {
      next(e)
      return
    }

    res.json({ success: true })
  })

  // Grabs asset from library and doesn't add view count
  app.get('/api/assets/:uuid', async (req, res, next) => {
    const id = req.params.uuid

    if (!isValidUUID(id)) {
      return res.status(404).send({ error: 'Not found' })
    }

    try {
      var result = await db.query(
        'sql/asset/wearable',
        `
        select
          id,
          name,
          description,
          author,
          issues,
          token_id,
          created_at,
          updated_at,
          hash,
          rejected_at,
          offer_prices,
          collection_id,
          custom_attributes,
          suppressed,
          category,
          default_settings
        from
          wearables
        where
          id = $1
      `,
        [id],
      )
    } catch (e) {
      next(e)
      return
    }

    if (result.rows[0]) {
      const asset = result.rows[0]
      asset.type = 'wearable'

      res.json({ success: true, asset })
      return
    }

    try {
      result = await db.query(
        'sql/asset/wearable',
        `
        select
          *
        from
          asset_library
        where
          id = $1
      `,
        [id],
      )
    } catch (e) {
      next(e)
      return
    }

    if (result.rows[0]) {
      const asset = result.rows[0]
      asset.type = 'asset'

      res.json({ success: true, asset })
      return
    }

    return res.status(404).send({ error: 'Not found' })
  })

  app.get('/assets/:id/play', cache(false), async (req, res) => {
    const isBase64 = typeof req.query.encoded === 'string'
    /**
     * We allow either a base64 encoded asset content or a UUID referencing an asset in the library
     */
    const isUUID = isValidUUID(req.params.id)
    if (!isBase64 && !isUUID) {
      return res.status(404).send({ success: false, error: 'Not found' })
    }

    let features: FeatureTemplate[] = []
    const id = req.params.id

    if (isBase64 && !isUUID) {
      try {
        features = JSON.parse(Buffer.from(req.params.id, 'base64').toString('utf-8'))
      } catch (e) {
        return res.status(400).send({ success: false, error: 'Invalid encoded content' })
      }
    } else if (isUUID) {
      const result = await db.query('embedded/get-space', `select id, hash, content from asset_library a where id= $1`, [id])
      const asset = result.rows[0]

      if (!asset) {
        res.json({ success: false })
        return
      }

      // filter out scripts
      features = asset.content.filter((f: FeatureTemplate | string) => typeof f !== 'string')
    }

    if (features.length === 0) {
      return res.status(404).send({ success: false, error: 'No features found in asset' })
    }

    const translate = (array: FeatureTemplate[], y: number, parent?: string) => {
      const progeny: Array<FeatureTemplate> = []

      array.forEach((f: FeatureTemplate & { id?: string; groupId?: string }) => {
        const id = uuid()
        f.id = id

        if (parent) {
          f.groupId = parent
        }

        if (f.position) {
          f.position[1] += y
        } else {
          f.position = [0, y, 0]
        }

        if (f.type === 'group' && f.children) {
          const children = f.children.slice()
          delete f.children

          progeny.push(...translate(children, y, id))
        }
      })

      return array.concat(progeny)
    }

    for (const f of features) {
      if (f.scale) {
        // ...
      } else {
        f.scale = [4, 4, 4]
      }
    }

    if (features.length == 1 && features[0].type != 'group') {
      features[0].position = [0, 0.75, 0]
    } else {
      features = translate(features, 1.75)
    }

    const summary = {
      kind: 'asset',
      is_common: false,
      _justGotMinted: false,
      id,
      name: 'asset-preview',
      parcel_id: null,
      owner: '0xa253d7cd38dc2d0b2e65ad42a7e4beb3c60a83ad',
      content: { features },
      width: 4,
      height: 4,
      depth: 4,
      created_at: '2023-05-23T15:28:34.997Z',
      updated_at: '2023-05-23T15:29:24.177Z',
      description: null,
      slug: 'c2c64c76-e0db-40d1-8f85-3e3580875388',
      settings: {},
      unlisted: false,
      visits: 4,
      lightmap_url: null,
      memoized_hash: '2ef8460666c5dd4cb0aac794c06854b55650669f',
      state: null,
      x1: 0,
      y1: 0,
      z1: 0,
      x2: 4,
      y2: 4,
      z2: 4,
      island: '',
      suburb: 'The void',
      address: 'Nowhere near',
      hash: '2ef8460666c5dd4cb0aac794c06854b55650669f',
      spaceId: id,
    }

    // fastboot JSON in <head> (see play.tsx for why)
    const head = (
      <head>
        <title>Asset</title>
        <JsonData id="space" data={summary} dataId={id} />
      </head>
    )

    res.send(renderComponent(res, head))
  })

  // AssetLibrary
  app.post('/api/library/add', passport.authenticate('jwt', { session: false }), addAssetToLibrary)
  app.post('/api/library/remove', passport.authenticate('jwt', { session: false }), removeAssetFromLibrary)
  app.post('/api/library/update', passport.authenticate('jwt', { session: false }), updateAssetFromLibrary)

  // Grabs asset content only and add to the view count
  app.post('/api/library/asset/:uuid', passport.authenticate('jwt', { session: false }), cache('10 seconds'), async (req: VoxelsUserRequest, res: Response) => {
    queryAndCallback(db, 'asset-library/get-asset-content', 'asset', [typeof req.params.uuid == 'string' ? req.params.uuid : '', req.user?.wallet], async (response) => {
      if (response.success) {
        let limited = false
        if ('rateLimit' in req) {
          const rateLimit = req.rateLimit as RateLimitInfo
          limited = rateLimit.current > 1
        } else {
          log.error('No rate limit info in request, check middle ware is working')
        }
        // update views count only 1 time per IP per day
        if (!limited) LibraryAsset.updateViewsCount(response.asset.id)
      }
      res.status(response.success ? 200 : 404).send(response)
    })
  })

  app.get(
    '/api/library/all.json',
    cache('10 seconds'),
    createRequestHandlerForQuery(db, 'asset-library/get-all-paged', 'assets', (req) => {
      const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : NaN
      const page = typeof req.query.page === 'string' ? parseInt(req.query.page, 10) : NaN

      return [
        `%${req.query.q || ''}%`,
        isNaN(limit) ? 50 : limit,
        isNaN(page) ? null : page,
        req.query.sort ? req.query.sort : 'id',
        req.query.asc === 'true',
        !!req.query.category ? req.query.category : null,
        !!req.query.featureType ? req.query.featureType : null,
      ]
    }),
  )
  app.get('/api/library/all/:wallet.json', passport.authenticate('jwt', { session: false }), cache('10 seconds'), async (req: VoxelsUserRequest, res: Response) => {
    if (typeof req.params.wallet !== 'string') {
      res.status(404).send({ success: false })
      return
    }
    if (req.params.wallet.toLowerCase() !== req.user?.wallet?.toLowerCase()) {
      res.status(400).send({ success: false })
      return
    }
    const limit = parseQueryInt(req.query.limit, 50)

    const page = parseQueryInt(req.query.page)

    queryAndCallback(
      db,
      'asset-library/get-all-by-author',
      'assets',
      [
        `%${req.query.q || ''}%`,
        limit,
        isNaN(page) ? null : page,
        req.user.wallet,
        req.query.privateOnly == 'true',
        req.query.sort ? req.query.sort : 'id',
        req.query.asc === 'true',
        !!req.query.category ? req.query.category : null,
        !!req.query.featureType ? req.query.featureType : null,
      ],
      (response) => {
        res.status(200).send(response)
      },
    )
  })
  app.get(
    '/api/library/features.json',
    cache('10 seconds'),
    createRequestHandlerForQuery(db, 'asset-library/get-features-paged', 'assets', (req) => {
      const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : NaN
      const page = typeof req.query.page === 'string' ? parseInt(req.query.page, 10) : NaN

      return [
        `%${req.query.q || ''}%`,
        isNaN(limit) ? 50 : limit,
        isNaN(page) ? null : page,
        req.query.sort ? req.query.sort : 'id',
        req.query.asc === 'true',
        !!req.query.category ? req.query.category : null,
        !!req.query.featureType ? req.query.featureType : null,
      ]
    }),
  )
  app.get(
    '/api/library/scripts.json',
    cache('10 second'),
    createRequestHandlerForQuery(db, 'asset-library/get-scripts-paged', 'assets', (req) => {
      const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : NaN
      const page = typeof req.query.page === 'string' ? parseInt(req.query.page, 10) : NaN

      return [`%${req.query.q || ''}%`, isNaN(limit) ? 50 : req.query.limit, isNaN(page) ? null : req.query.page, req.query.sort ? req.query.sort : 'id', req.query.asc === 'true']
    }),
  )

  app.get(
    '/api/library/info.json',
    cache('30 seconds'),
    passport.authenticate(['jwt', 'anonymous'], { session: false }),
    createRequestHandlerForQuery(db, 'asset-library/get-library-info', 'info', (req) => [
      `%${req.query.q || ''}%`,
      !!req.query.category ? req.query.category : null,
      !!req.query.featureType ? req.query.featureType : null,
      (req.user as Express.User & { wallet?: string })?.wallet,
      req.query.privateOnly == 'true',
    ]),
  )
}
