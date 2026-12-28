import http from 'http'
import QueryString from 'querystring'
import { v7 as uuid } from 'uuid'
import WebSocket, { WebSocketServer } from 'ws'
import { GridClientMessage } from '../../common/messages/grid'
import { validDevice, watchDevice } from '../../common/device'
import db from '../pg'
import Avatar from '../avatar'
import authParcelFn from '../auth-parcel'
import { named } from '../lib/logger'
import Parcel, { ParcelAuthRef } from '../parcel'
import { VoxelsUser } from '../user'
import { GridClient } from './GridClient'
import { GridClusterMessage, GridClusterMessageBroker } from './GridClusterMessageBroker'
import GridShard from './GridShard'
import { GridShardMessage } from './GridShardMessage'
import { PatchSet } from './PatchSet'
import { ParcelAuthResult } from '../../common/messages/parcel'

const CLIENT_INACTIVITY_TIMEOUT = 40000

const log = named('Grid')

export default class GridSocket {
  private wss: WebSocketServer
  private worldGridShard: GridShard
  private patches: PatchSet
  private pendingState = new Map<number, Record<string, unknown>>()
  private gridCluster: GridClusterMessageBroker

  constructor(
    server: http.Server,
    path: string,
    verify: (token: string) => Promise<null | {
      wallet: string
    }>,
    gridCluster: GridClusterMessageBroker,
  ) {
    log.info(`Starting grid server`)

    this.gridCluster = gridCluster
    this.patches = new PatchSet((message) => gridCluster.publish(message))
    this.worldGridShard = new GridShard(
      (id) => this.worldGetParcel(id),
      (p, f) => this.worldGetFeature(p, f),
      (id) => this.worldGetState(id),
      (m) => this.worldPublishShardMessage(m),
      (p, u) => this.worldAuthParcel(p, u),
    )

    gridCluster.subscribe((message) => {
      this.worldGridShard.handleShardMessage(message)
    })

    this.wss = new WebSocketServer({
      server,
      path,
      verifyClient: async (info, done) => {
        const setUser = (user: VoxelsUser | null): void => {
          ;(info.req as http.IncomingMessage & { user: VoxelsUser | null }).user = user
        }

        const token = tryGetToken(info.req.url!)
        if (!token) {
          setUser(null)
          done(true)
        } else {
          const user = await verify(token)
          if (user && (await validDevice(db, user).catch(() => false))) {
            setUser({
              ...user,
              suspended: await Avatar.getSuspended(user.wallet),
              moderator: await Avatar.isModerator(user.wallet),
            })
            done(true)
          } else {
            done(false, 401, 'Unauthorized')
          }
        }
      },
    })

    this.wss.on('error', (e: unknown) => {
      let errorMessage = 'grid-socket socket error'
      const socketErrorMessage = typeof e === 'object' ? e?.toString() : null
      if (socketErrorMessage) errorMessage += `: ${socketErrorMessage}`
      log.error(errorMessage)
    })

    this.wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
      const client: GridClient = {
        id: uuid(),
        user: (req as any).user,
        send: (message) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(message))
          }
        },
        close: () => ws.close(),
      }

      this.worldGridShard.addClient(client)
      if (client.user?.device) ws.once('close', watchDevice(db, client.user, client.close))

      ws.on('error', (e) => {
        log.error(`Message handling error: ${e.toString()}`)
      })

      ws.on('message', (data) => {
        const msg = tryParse(data as unknown as string)
        if (!msg) return

        try {
          this.worldGridShard.handleClientMessage(client, msg)
        } catch (e: any) {
          log.error(`Message handling error: ${e.toString()}`)
          // @ts-ignore
          Bugsnag.notify(e)
        }
      })

      ws.on('close', () => {
        this.worldGridShard.removeClient(client)
      })
    })

    setInterval(() => {
      this.worldGridShard.removeInactiveClients(CLIENT_INACTIVITY_TIMEOUT)
    }, 5000)

    setInterval(() => {
      let count = 0
      for (const [id, patch] of this.pendingState) {
        this.pendingState.delete(id)
        Parcel.patchState(id, patch).catch((err) => log.error('Could not save parcel state', err))
        if (++count === 10) break
      }
    }, 2000)
  }

  private worldGetParcel(parcelId: number) {
    return Parcel.loadRef(parcelId)
  }

  private async worldGetFeature(parcel: ParcelAuthRef, featureId: string): Promise<unknown | null> {
    const full = await Parcel.load(parcel.id)
    if (!full?.content?.features) return null
    for (const feature of full.content.features) {
      if (feature.uuid === featureId) return feature
    }
    return null
  }

  private worldGetState(parcelId: number) {
    return Parcel.getState(parcelId)
  }

  async publishParcelStatePatch(parcelId: number, patch: Record<string, unknown>) {
    await this.worldPublishShardMessage({
      type: 'patchStateCreate',
      payload: { parcelId, patch, sender: 'showbox-light' },
    })
  }

  private async worldPublishShardMessage(message: GridShardMessage): Promise<void> {
    if (message.type === 'patchCreate') {
      this.patches.add(message.payload.parcelId, message.payload.patch)
    } else if (message.type === 'patchStateCreate' && !message.payload.patch.__mop) {
      // Queue only changed features. Replaying a whole parcel can erase a newer signature.
      const { parcelId, patch } = message.payload
      this.pendingState.set(parcelId, Object.assign(this.pendingState.get(parcelId) || {}, patch))
    }

    this.gridCluster.publish(message)
  }

  private worldAuthParcel(parcel: ParcelAuthRef, user: VoxelsUser | null): Promise<ParcelAuthResult> {
    return authParcelFn(parcel, user)
  }

  removeClientsByWallet(wallet: string) {
    this.worldGridShard.removeClientsByWallet(wallet)
  }
}

function tryParse(data: string): GridClientMessage | null {
  try {
    return JSON.parse(data)
  } catch (ex) {
    return null
  }
}

function tryGetToken(url: string): string | null {
  const token = QueryString.parse(url.split('?')[1])['auth_token']
  if (typeof token === 'string') return token
  return null
}
