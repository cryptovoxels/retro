import { islandEvents } from '../../islands'
import { PatchMessage, PatchStateMessage } from '../../../common/messages/grid'
import log from '../../lib/logger'
import db from '../../pg'
import { GridClusterListener, GridClusterMessage, GridClusterMessageBroker } from '../GridClusterMessageBroker'

const PATCH_CHANNEL = 'patch'
type PatchChannelPayload = {
  sender: string | null
  msg: PatchStateMessage | PatchMessage
}

const META_UPDATE_CHANNEL = 'broadcastmeta'
type MetaUpdateChannelPayload = {
  id: number // Of parcel
}

const BROADCAST_SCRIPT_CHANNEL = 'broadcastscript'
type BroadcastScriptChannelPayload = {
  id: number // Of parcel
}

const CHANNEL_NAMES = [PATCH_CHANNEL, META_UPDATE_CHANNEL, BROADCAST_SCRIPT_CHANNEL, 'guestbook', 'look_saved'] as const

type ChannelName = (typeof CHANNEL_NAMES)[number]

const isChannelName = (channel: string): channel is ChannelName => CHANNEL_NAMES.includes(channel as ChannelName)

export default class PgGridClusterMessageBroker implements GridClusterMessageBroker {
  private publisher: GridClusterMessageBroker['publish'] | null = null
  private listeners: GridClusterListener[] = []

  constructor() {
    db.connect().then((client) => {
      // Postgres delivers this only after the island and its parcels commit.
      client.query('LISTEN island_published').then(() => islandEvents.emit('listening'))
      CHANNEL_NAMES.forEach((channel) => {
        client.query(`LISTEN ${channel}`)
      })

      client.on('notification', (notification) => {
        const channel = notification.channel
        if (channel === 'island_published') {
          const id = Number(notification.payload)
          if (Number.isSafeInteger(id) && id > 0) islandEvents.emit('published', id)
          return
        }
        if (!isChannelName(channel)) {
          log.warn(`unrecognised channel name: ${JSON.stringify(notification)}`)
          return
        }

        if (!notification.payload) {
          log.warn(`malformed notification received: ${JSON.stringify(notification)}`)
          return
        }

        const payload = JSON.parse(notification.payload)
        const message = mapFromPgNotificationArgs(channel, payload)

        if (message === null) {
          log.warn(`malformed notification received: ${JSON.stringify(notification)}`)
          return
        }

        this.listeners.forEach((l) => l(message))
      })

      this.publisher = (message) => {
        const [channel, payload] = mapToPgNotificationArgs(message)
        log.debug(`pg_notify: Size ${new TextEncoder().encode(JSON.stringify(payload)).length}`)
        client.query(`select pg_notify('${channel}', $1::text)`, [payload]).catch((e) => {
          log.error('pg_notify error:' + e.toString())
        })
      }
    })
  }

  publish(message: GridClusterMessage): void {
    this.publisher && this.publisher(message)
  }

  subscribe(listener: GridClusterListener): void {
    this.listeners.push(listener)
  }
}

type BookPayload = Extract<GridClusterMessage, { type: 'guestbook' }>['payload']
type LookPayload = Extract<GridClusterMessage, { type: 'look' }>['payload']
type ChannelPayload = LookPayload | PatchChannelPayload | MetaUpdateChannelPayload | BroadcastScriptChannelPayload | BookPayload

const createPatchNotificationArgs = (payload: PatchChannelPayload): [channelName: ChannelName, payload: ChannelPayload] => ['patch', payload]
const createMetaUpdateNotificationArgs = (payload: MetaUpdateChannelPayload): [channelName: ChannelName, payload: ChannelPayload] => ['broadcastmeta', payload]
const createScriptUpdateNotificationArgs = (payload: BroadcastScriptChannelPayload): [channelName: ChannelName, payload: ChannelPayload] => ['broadcastscript', payload]

export function mapToPgNotificationArgs(message: GridClusterMessage): [channelName: ChannelName, payload: ChannelPayload] {
  switch (message.type) {
    case 'look':
      return ['look_saved', message.payload]
    case 'guestbook':
      return ['guestbook', message.payload]
    case 'patchCreate':
      return createPatchNotificationArgs({
        sender: message.payload.sender,
        msg: {
          type: 'patch',
          parcelId: message.payload.parcelId,
          patch: message.payload.patch,
        },
      })
    case 'patchStateCreate':
      return createPatchNotificationArgs({
        sender: message.payload.sender,
        msg: {
          type: 'patch-state',
          parcelId: message.payload.parcelId,
          patch: message.payload.patch,
        },
      })
    case 'metaUpdate':
      return createMetaUpdateNotificationArgs({
        id: message.payload.parcelId,
      })
    case 'scriptUpdate':
      return createScriptUpdateNotificationArgs({
        id: message.payload.parcelId,
      })
  }
}

export function mapFromPgNotificationArgs(channel: ChannelName, payload: unknown): GridClusterMessage | null {
  switch (channel) {
    case 'look_saved':
      return { type: 'look', payload: payload as LookPayload }
    case 'guestbook':
      return { type: 'guestbook', payload: payload as BookPayload }
    case PATCH_CHANNEL: {
      const p = payload as PatchChannelPayload
      switch (p.msg.type) {
        case 'patch':
          return {
            type: 'patchCreate',
            payload: {
              parcelId: p.msg.parcelId,
              patch: p.msg.patch,
              sender: p.sender!,
            },
          }
        case 'patch-state':
          return {
            type: 'patchStateCreate',
            payload: {
              parcelId: p.msg.parcelId,
              patch: p.msg.patch,
              sender: p.sender!,
            },
          }
      }
    }
    case META_UPDATE_CHANNEL: {
      const p = payload as MetaUpdateChannelPayload
      return {
        type: 'metaUpdate',
        payload: {
          parcelId: p.id,
        },
      }
    }
    case BROADCAST_SCRIPT_CHANNEL: {
      const p = payload as BroadcastScriptChannelPayload
      return {
        type: 'scriptUpdate',
        payload: {
          parcelId: p.id,
        },
      }
    }
  }
}
