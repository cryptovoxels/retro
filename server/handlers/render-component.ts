import { readFileSync } from 'node:fs'
import path from 'node:path'
import { VNode } from 'preact'
import type { Response } from 'express'
import { noCache } from '../cache'
import { render } from 'preact-render-to-string'
import config from '../../common/config'
import { named } from '../lib/logger'

const log = named('RenderComponent')
const { BABYLON_BUNDLE_URL } = require('../../vendor/library/urls.js')

// THE GREAT MERGE: one bundle for web pages and the in-world engine.
const assets = config.isDevelopment ? { client: '/proxy/web/client.js', css: '/app.css', showbox: '/showbox.css', babylon: BABYLON_BUNDLE_URL } : JSON.parse(readFileSync(path.join(process.cwd(), 'dist/client-manifest.json'), 'utf8'))

/*
 Render a component to static html, moving the <head /> element into
 the head
*/

export default function renderComponent(res: Response, component: VNode) {
  noCache(res)
  let html: string

  if (config.isDevelopment) {
    html = render(component, {})
  } else {
    try {
      html = render(component, {})
    } catch (e: any) {
      log.error(`renderComponent: ${e.toString()}`)
      html = `<p>Page failed to render 🎺 - sad trombone<br/><br/><pre><code>${e.toString()}</code></pre></p>`

      // @ts-ignore
      Bugsnag.notify(e)
    }
  }

  let head = ''

  if (html.match(/<head>/)) {
    head = html.match(/<head>([\s\S]+)<\/head>/)![1]
    html = html.replace(/<head>([\s\S]+)<\/head>/, '')
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=overlays-content">
  <link rel="shortcut icon" href="/favicon.png" />
  <link rel="stylesheet" href="${res.req?.path.startsWith('/golive/broadcast') ? assets.showbox : assets.css}" data-app="${assets.css}" data-showbox="${assets.showbox}" />
  ${head}
</head>
<body>
  ${html}
</body>

${`<script defer src='${assets.babylon}'></script>`}
<script type="module" src="${assets.client}"></script>
</html>`
}
