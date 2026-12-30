import { requestLog } from '../../common/request-log'
// ABOUTME: Wearable + free avatar + parcel thumb renderer - GET holds until webp/png ready, then 302 to CDN (or 503 Retry-After).

import './bootstrap'
import { createHash } from 'crypto'
import express from 'express'
import path from 'path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { thumbKey, thumbUrl } from '../../common/renderable/thumb-url'
import { fileURLToPath } from 'url'
import { loadFreeAvatarSrc, loadGhosts, loadIslands, loadLots, loadParcelRecord, loadWearableVox } from './db'
import { embedUrls, parcelPreviewUrls } from './embed'
import { hasThumb, hasParcelThumb, parcelCdnUrl, ugcConfigured, uploadThumb, uploadParcelThumb } from './s3'
import { closeBrowser, renderAvatar, renderParcel, renderWearable, setPageBase, warmBrowser } from './browser'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RETRY_AFTER = '10'
const ASSET_ORIGIN = process.env.ASSET_PATH || 'https://www.voxels.com'
// Local orbit pages load /api/* from the page origin; point at the main server.
const API_ORIGIN = process.env.API_ORIGIN || 'http://127.0.0.1:9000'

const app = express()
app.use(requestLog('renderer'))
const port = process.env.PORT || '8080'

app.use((_req, res, next) => {
  res.set('access-control-allow-origin', '*')
  next()
})

function mountRoutes(r: express.Router | express.Express) {
  r.get('/health', (_req, res) => {
    res.status(200).end('up')
  })

  // The UGC bucket allows the game origin, but local and embedded previews also need its bytes.
  r.get('/ugc/*', async (req, res) => {
    try {
      const asset = await fetch('https://ugc.voxels.com/' + req.url.slice('/ugc/'.length), { redirect: 'error' })
      if (!asset.ok || !asset.body) return res.sendStatus(asset.status)
      res.set('X-Content-Type-Options', 'nosniff').type('application/octet-stream')
      res.set('Cache-Control', asset.headers.get('cache-control') || 'public, max-age=3600')
      await pipeline(Readable.fromWeb(asset.body as any), res)
    } catch {
      if (!res.headersSent) res.sendStatus(502)
    }
  })

  r.get('/v1/wearable/:id.:ext(gif|png|webp)', async (req, res) => {
    const id = String(req.params.id || '')
    if (!UUID_RE.test(id)) {
      res.status(400).end('bad id')
      return
    }

    const ext = req.params.ext
    const type = 'image/' + ext
    const key = thumbKey('wearable', id, ext)
    const cdn = thumbUrl('wearable', id, ext)
    const ugc = ugcConfigured()

    try {
      if (ugc && (await hasThumb(key))) {
        res.redirect(302, cdn)
        return
      }

      const vox = await loadWearableVox(id)
      if (!vox) {
        res.status(404).end('not found')
        return
      }

      const image = await renderWearable(key, vox, type)
      if (ugc) await uploadThumb(key, image, type).catch((e) => console.error('[renderer] upload', id, e.message))
      res.type(type).send(image)
    } catch (e: any) {
      const code = e?.code
      if (code === 'BUSY' || code === 'TIMEOUT') {
        res.set('Retry-After', RETRY_AFTER)
        res.status(503).end('try again')
        return
      }
      console.error('[renderer]', id, e)
      res.status(500).end('render failed')
    }
  })

  r.get('/v1/avatar/:id.webp', async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).end('bad id')
      return
    }

    try {
      const src = await loadFreeAvatarSrc(id)
      if (!src?.startsWith('ugc://')) {
        res.status(404).end('not found')
        return
      }

      // src hash in the key so swapping a row's vrm gets a fresh thumb
      const name = `${id}-${createHash('sha1').update(src).digest('hex').slice(0, 8)}`
      const key = thumbKey('avatar', name)
      const cdn = thumbUrl('avatar', name)
      const ugc = ugcConfigured()

      if (ugc && (await hasThumb(key))) {
        res.redirect(302, cdn)
        return
      }

      const webp = await renderAvatar(key, 'https://ugc.voxels.com/' + src.slice(6))
      if (!ugc) {
        res.type('image/webp').status(200).send(webp)
        return
      }
      await uploadThumb(key, webp)
      res.redirect(302, cdn)
    } catch (e: any) {
      const code = e?.code
      if (code === 'BUSY' || code === 'TIMEOUT') {
        res.set('Retry-After', RETRY_AFTER)
        res.status(503).end('try again')
        return
      }
      console.error('[renderer] avatar', id, e)
      res.status(500).end('render failed')
    }
  })

  r.get('/v1/parcel/:id.json', async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).end('bad id')
      return
    }
    try {
      const record = await loadParcelRecord(id)
      if (!record) {
        res.status(404).end('not found')
        return
      }
      const [embeds, lots, islands, ghosts] = await Promise.all([embedUrls(parcelPreviewUrls(record)), loadLots(record), loadIslands(record.island), loadGhosts(id)])
      res.json({ record, embeds, world: { lots, islands, ghosts } })
    } catch (e) {
      console.error('[renderer] parcel json', id, e)
      res.status(500).end('db failed')
    }
  })

  async function serveParcelThumb(req: express.Request, res: express.Response, ext: 'webp' | 'png') {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).end('bad id')
      return
    }

    const mime = ext === 'png' ? 'image/png' : 'image/webp'
    const cdn = parcelCdnUrl(id, ext)
    const ugc = ugcConfigured()

    try {
      if (ugc && (await hasParcelThumb(id, ext))) {
        res.redirect(302, cdn)
        return
      }

      const record = await loadParcelRecord(id)
      if (!record) {
        res.status(404).end('not found')
        return
      }

      const bytes = await renderParcel(id, record, mime)
      if (!ugc) {
        res.type(mime).status(200).send(bytes)
        return
      }
      await uploadParcelThumb(id, bytes, ext)
      res.redirect(302, cdn)
    } catch (e: any) {
      const code = e?.code
      if (code === 'BUSY' || code === 'TIMEOUT') {
        res.set('Retry-After', RETRY_AFTER)
        res.status(503).end('try again')
        return
      }
      console.error('[renderer] parcel', id, e)
      res.status(500).end('render failed')
    }
  }

  r.get('/v1/parcel/:id.webp', (req, res) => serveParcelThumb(req, res, 'webp'))
  r.get('/v1/parcel/:id.png', (req, res) => serveParcelThumb(req, res, 'png'))

  r.get('/v1/parcel/:id.html', async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).end('bad id')
      return
    }
    try {
      const record = await loadParcelRecord(id)
      if (!record) {
        res.status(404).end('not found')
        return
      }
    } catch (e) {
      console.error('[renderer] parcel html', id, e)
      res.status(500).end('db failed')
      return
    }
    // Ingress strips /renderer before Express sees the path; assets still live under /renderer.
    res.type('html').status(200).send(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
    body{
    font-family: sans-serif; font-size: 22px; font-weight: bold;}
    html,body,#c{margin:0;width:100%;height:100%;overflow:hidden;display:block}
    </style>
    <script src="/renderer/vendor/library-9.37.2.min.js"></script>
  </head>
  <body>
    <canvas id="c"></canvas>
    <script src="/renderer/page/stub-storage.js"></script>
    <script type="module" src="/renderer/page/parcel-bundle.js"></script>
    <script type="module">
      fetch(location.pathname.replace(/\\.html$/, '.json'))
        .then((r) => {
          if (!r.ok) throw new Error('json ' + r.status)
          return r.json()
        })
        .then((data) => window.orbitParcelPreview(data.record, data.embeds, data.world))
        .catch((e) => console.error('[orbit]', e))
    </script>
  </body>
</html>`)
  })

  r.get('/', (_req, res) => {
    res.status(200).end('vox renderer')
  })
}

mountRoutes(app)
// Ingress path prefix /renderer forwards the full path; mount the same routes there.
const underRenderer = express.Router()
mountRoutes(underRenderer)
app.use('/renderer', underRenderer)

async function proxyTextures(req: express.Request, res: express.Response) {
  try {
    const url = `${ASSET_ORIGIN}/textures${req.url}`
    const r = await fetch(url)
    if (!r.ok) {
      res.status(r.status).end()
      return
    }
    res.set('content-type', r.headers.get('content-type') || 'image/png')
    res.set('access-control-allow-origin', '*')
    res.send(Buffer.from(await r.arrayBuffer()))
  } catch (e) {
    console.error('[renderer] texture proxy', req.url, e)
    res.status(502).end('proxy fail')
  }
}

async function proxyApi(req: express.Request, res: express.Response) {
  try {
    const url = `${API_ORIGIN}/api${req.url}`
    const r = await fetch(url, {
      method: req.method,
      headers: { accept: req.headers.accept || '*/*' },
    })
    res.status(r.status)
    res.set('content-type', r.headers.get('content-type') || 'application/json')
    res.set('access-control-allow-origin', '*')
    res.send(Buffer.from(await r.arrayBuffer()))
  } catch (e) {
    console.error('[renderer] api proxy', req.url, e)
    res.status(502).end('proxy fail')
  }
}

// Parcel mesher loads /textures/atlas-ao* relative to the page origin.
app.use('/textures', proxyTextures)
app.use('/renderer/textures', proxyTextures)
// Dev: local orbit pages may still hit /api/* on the page host.
app.use('/api', proxyApi)

app.use('/page', express.static(path.join(__dirname, '../page')))
app.use('/renderer/page', express.static(path.join(__dirname, '../page')))
app.use('/vendor', express.static(path.join(__dirname, '../../dist/vendor')))
app.use('/renderer/vendor', express.static(path.join(__dirname, '../../dist/vendor')))

const server = app.listen(port, () => {
  setPageBase(`http://127.0.0.1:${port}`)
  console.log(`renderer listening on ${port}`)
  void warmBrowser()
})

async function shutdown() {
  server.close()
  await closeBrowser()
  process.exit(0)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

// Never let a stray promise kill the service (DO restarts loop).
process.on('unhandledRejection', (err) => {
  console.error('[renderer] unhandledRejection', err)
})
process.on('uncaughtException', (err) => {
  console.error('[renderer] uncaughtException', err)
})
