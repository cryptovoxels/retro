import { performance } from 'perf_hooks'
import { guestMessage, signed } from '../../common/helpers/guest-book'
import type { FeatureRecord, GuestBookRecord } from '../../common/messages/feature'
import { costumeLimit } from '../../common/messages/costumes'
import { authFeature } from '../auth-parcel'
import Parcel, { ParcelAuthRef } from '../parcel'
import log from '../lib/logger'
import { sendNerfLogToSlack } from '../jobs/send-slack-log'
import {
  DeleteFeatureMessage,
  GridClientMessage,
  GridMessage,
  ParcelAuthMessage,
  ParcelMetaMessage,
  ParcelScriptMessage,
  PatchErrorMessage,
  PatchMessage,
  PatchStateMessage,
  SubscriptionMessage,
  SuspendedMessage,
} from '../../common/messages/grid'
import { GridClient } from './GridClient'
import { GridShardMessage } from './GridShardMessage'
import { ParcelAuthResult } from '../../common/messages/parcel'
import { VoxelsUser } from '../user'

type StatefulGridClient = GridClient & {
  parcelSubscriptions: Set<number>
  lastSeen: number
  sandboxCheckpoints: Set<number>
  editable: Set<number>
  lastMop: number
  mopParcel?: number
}

export default class GridShard {
  private clientsById: Map<string, StatefulGridClient> = new Map<string, StatefulGridClient>()
  private clientsByWallet: Map<string, Set<string>> = new Map<string, Set<string>>()
  private clientsByParcelId: Map<number, Set<string>> = new Map<number, Set<string>>()

  public constructor(
    private getParcel: (parcelId: number) => Promise<ParcelAuthRef | null>,
    private getFeature: (parcel: ParcelAuthRef, featureId: string) => Promise<unknown | null>,
    private getState: (parcelId: number) => Promise<Record<string, unknown> | null>,
    private publishShardMessage: (message: GridShardMessage) => Promise<void>,
    private authParcel: (parcel: ParcelAuthRef, user: VoxelsUser | null) => Promise<ParcelAuthResult>,
  ) {}

  public get clients(): GridClient[] {
    return Array.from(this.clientsById.values())
  }

  public handleShardMessage(message: GridShardMessage): void {
    switch (message.type) {
      case 'patchCreate':
        this.broadcastGridMessage(message.payload.parcelId, message.payload.sender, {
          type: 'patch',
          parcelId: message.payload.parcelId,
          patch: message.payload.patch,
        })
        break
      case 'patchStateCreate':
        this.broadcastGridMessage(message.payload.parcelId, message.payload.sender, {
          type: 'patch-state',
          parcelId: message.payload.parcelId,
          patch: message.payload.patch,
        })
        break
      case 'look': {
        // NOTIFY cannot carry a full display. Load the committed group once per shard with viewers.
        const { parcelId, ids, sender } = message.payload
        const readers = this.clientsByParcelId.get(parcelId)
        if (!readers?.size || (readers.size === 1 && readers.has(sender))) break
        Parcel.load(parcelId)
          .then((parcel) => {
            const features: Record<string, FeatureRecord> = {}
            for (const id of ids) {
              const piece = parcel?.getFeatureByUuid(id)
              if (!piece) return
              features[id] = piece
            }
            this.broadcastGridMessage(parcelId, sender, { type: 'patch', parcelId, patch: { features } })
          })
          .catch((err) => log.error('Could not refresh look', err))
        break
      }
      case 'guestbook': {
        // NOTIFY has an 8k limit. Only servers with readers need the book.
        const { parcelId, uuid, sender } = message.payload
        const readers = this.clientsByParcelId.get(parcelId)
        if (!readers?.size || (readers.size === 1 && readers.has(sender))) break
        this.getState(parcelId)
          .then((state) => {
            if (state?.[uuid]) this.broadcastGridMessage(parcelId, sender, { type: 'patch-state', parcelId, patch: { [uuid]: state[uuid] } })
          })
          .catch((err) => log.error('Could not refresh guestbook', err))
        break
      }
      case 'metaUpdate':
        this.broadcastParcelMeta(message.payload.parcelId)
        break
      case 'scriptUpdate':
        this.broadcastParcelScriptUpdate(message.payload.parcelId)
        break
      default: {
        const n: never = message
        log.warn(`unhandled grid cluster message type: ${JSON.stringify(n)}`)
      }
    }
  }

  public handleClientMessage(client: GridClient, message: GridClientMessage): void {
    const statefulClient = this.clientsById.get(client.id)
    if (!statefulClient) {
      log.error('received message from unregistered client')
      return
    }
    statefulClient.lastSeen = performance.now()
    switch (message.type) {
      case 'subscription':
        this.handleSubscription(statefulClient, message)
        break
      case 'patch':
        this.handlePatch(statefulClient, message).catch((err) => {
          log.error('Could not save parcel edit', err)
          this.sendPatchError(statefulClient, message, 'Could not save this edit. Reload the parcel to check it.')
        })
        break
      case 'patch-state':
        if (message.patch?.__mop !== undefined) return this.mop(statefulClient, message)
        this.handlePatchState(statefulClient, message).catch((err) => {
          log.error('Could not save parcel state', err)
          client.send({ type: 'patch-error', parcelId: message.parcelId, patch: {}, error: 'Could not save. Please try again.' })
        })
        break
      case 'delete-feature':
        this.handleDeleteFeature(statefulClient, message)
        break
      case 'ping':
        statefulClient.send({ type: 'pong' })
        break
      default: {
        const n: never = message
        log.error('unhandled message type: ' + JSON.stringify(n))
      }
    }
  }

  public addClient(client: GridClient): void {
    const statefulClient: StatefulGridClient = {
      ...client,
      parcelSubscriptions: new Set(),
      sandboxCheckpoints: new Set(),
      editable: new Set(),
      lastMop: -Infinity,
      lastSeen: performance.now(),
    }

    this.clientsById.set(statefulClient.id, statefulClient)

    if (statefulClient.user?.wallet) {
      const wallet = statefulClient.user.wallet.toLowerCase()
      const previousClientsForWallet = this.clientsByWallet.get(wallet) || new Set<string>()
      const clientsForWallet = previousClientsForWallet.add(statefulClient.id)
      this.clientsByWallet.set(wallet, clientsForWallet)
    }

    if (statefulClient.user?.suspended) {
      this.sendSuspended(statefulClient)
    }
  }

  public removeClient(client: GridClient): void {
    const statefulClient = this.clientsById.get(client.id)
    if (!statefulClient) {
      return
    }

    const wallet = statefulClient.user?.wallet?.toLowerCase()

    this.clientsById.delete(statefulClient.id)

    for (const parcelId of Array.from(statefulClient.parcelSubscriptions)) {
      this.clientsByParcelId.get(parcelId)!.delete(statefulClient.id)
    }

    if (wallet) {
      this.clientsByWallet.get(wallet)!.delete(statefulClient.id)
    }
  }

  public removeClientsByWallet(wallet: string) {
    const clientsForWallet = this.clientsByWallet.get(wallet)
    if (clientsForWallet) {
      Array.from(clientsForWallet.values()).forEach((id) => this.clientsById.get(id)!.close())
    }
  }

  public removeInactiveClients(maxMilliSeconds: number) {
    Array.from(this.clientsById.values()).forEach((client) => {
      if (performance.now() - client.lastSeen > maxMilliSeconds) {
        client.close()
      }
    })
  }

  private sendSuspended(client: StatefulGridClient) {
    const msg: SuspendedMessage = {
      type: 'suspended',
      reason: client.user!.suspended!.reason,
      expiresAt: client.user!.suspended!.expires_at as any,
    }
    client.send(msg)
  }

  private sendPatchError(client: StatefulGridClient, originalPatch: PatchMessage, error: string) {
    const msg: PatchErrorMessage = {
      type: 'patch-error',
      patch: originalPatch.patch,
      parcelId: originalPatch.parcelId,
      error,
    }
    client.send(msg)
  }

  private forEachClientInParcel(callingFuncName: string, parcelId: number, callback: (client: StatefulGridClient) => void) {
    const clientsForParcel = this.clientsByParcelId.get(parcelId)
    if (clientsForParcel) {
      for (const clientId of Array.from(clientsForParcel)) {
        const client = this.clientsById.get(clientId)
        if (client) {
          callback(client)
        } else {
          //@TODO: investigate why client is undefined
          // https://app.shortcut.com/cryptovoxels/story/2888/catch-client-null-in-gridshard
          log.error(`GridShard.${callingFuncName}(parcelId=${parcelId}): ERROR: client ID '${clientId}' in clientsByParcelId.get(${parcelId}) is missing from clientsById!`)
        }
      }
    }
  }

  /**
   * Send new Auth to all users in the parcel and new Meta. (useful if parcel owner just set the parcel as Sandbox, or if he changed the collaborators.)
   * @param parcelId
   * @returns
   */
  private async broadcastParcelMeta(parcelId: number) {
    const parcel = await this.getParcel(parcelId)

    if (parcel) {
      this.forEachClientInParcel('broadcastParcelMeta', parcelId, (client) => {
        const msg: ParcelMetaMessage = {
          type: 'parcel-meta',
          parcelId,
          meta: parcel,
        }

        client.send(msg)

        this.sendAuth(parcel, client)
      })
    }
  }

  /**
   * Send a trigger to refresh the Parcel script.
   * @param parcelId
   * @returns
   */
  private async broadcastParcelScriptUpdate(parcelId: number) {
    const msg: ParcelScriptMessage = {
      type: 'parcel-script',
      parcelId,
    }

    this.forEachClientInParcel('broadcastParcelScriptUpdate', parcelId, (client) => client.send(msg))
  }

  private async handleSubscription(client: StatefulGridClient, msg: SubscriptionMessage) {
    if (typeof msg.parcelId != 'number') return

    if (msg.subscribed) {
      const parcel = await this.getParcel(msg.parcelId)

      if (parcel) {
        client.parcelSubscriptions.add(parcel.id)
        const previousSubscribedClientsForParcel = this.clientsByParcelId.get(parcel.id) || new Set<string>()
        const subscribedClientsForParcel = previousSubscribedClientsForParcel.add(client.id)
        this.clientsByParcelId.set(parcel.id, subscribedClientsForParcel)

        this.sendAuth(parcel, client)

        sendParcelState(client, parcel.id, (await this.getState(parcel.id)) || {})
      }
    } else {
      client.parcelSubscriptions.delete(msg.parcelId)
      client.editable.delete(msg.parcelId)
      this.clientsByParcelId.get(msg.parcelId)?.delete(client.id)
    }
  }

  private async sendAuth(parcel: ParcelAuthRef, client: StatefulGridClient) {
    const auth = await this.authParcel(parcel, client.user)
    if (auth && !client.user?.suspended && client.parcelSubscriptions.has(parcel.id)) client.editable.add(parcel.id)
    else client.editable.delete(parcel.id)

    const parcelAuthMsg: ParcelAuthMessage = {
      type: 'parcel-auth',
      hash: parcel.hash,
      parcelId: parcel.id,
      auth,
    }
    client.send(parcelAuthMsg)
  }

  private mop(client: StatefulGridClient, { parcelId, patch }: PatchStateMessage) {
    if (!client.editable.has(parcelId)) return
    const now = performance.now()
    const { ink, pose } = patch.__mop || {}
    // A 128px two-bit alpha mask fits in a single 8k grid notification.
    if (ink === '') {
      if (client.mopParcel !== parcelId) return
      client.mopParcel = undefined
    } else {
      if (now - client.lastMop < 120 || typeof ink !== 'string' || ink.length !== 5464 || !/^[A-Za-z0-9+/]+==$/.test(ink)) return
      if (!Array.isArray(pose) || pose.length !== 6 || !pose.every(Number.isFinite) || pose[4] <= 0 || pose[4] > 4 || pose[5] <= 0 || pose[5] > 2) return
      client.lastMop = now
      client.mopParcel = parcelId
    }
    const preview = { sender: client.id, ink, pose: ink ? pose : null, buff: patch.__mop.buff === true }
    void this.publishShardMessage({ type: 'patchStateCreate', payload: { parcelId, sender: client.id, patch: { __mop: preview } } })
  }

  private async handlePatch(client: StatefulGridClient, msg: PatchMessage) {
    if (typeof msg.parcelId != 'number') return
    const parcel = await this.getParcel(msg.parcelId)
    if (!parcel) {
      this.sendPatchError(client, msg, 'Invalid parcel')
      log.warn(`user tried to patch an invalid parcel "${msg.parcelId}"`)
      return
    }
    const authResult = await this.authParcel(parcel, client.user)

    if (!authResult) {
      this.sendPatchError(client, msg, 'Incorrect permissions')
      log.warn('user tried to patch a parcel without correct permissions')
      return
    }

    if (!client.user && 'features' in msg.patch && !parcel.sandbox) {
      this.sendPatchError(client, msg, 'Incorrect permissions')
      log.warn('user tried to patch a parcel without correct permissions')
      return
    }

    if (parcel.sandbox && authResult === 'Sandbox' && !client.sandboxCheckpoints.has(msg.parcelId)) {
      client.sandboxCheckpoints.add(msg.parcelId)
      if (parcel instanceof Parcel) {
        await parcel.ensureSandboxCheckpoint()
      }
    }

    if (msg.patch.look) {
      const features = msg.patch.features as Record<string, FeatureRecord>
      const ids = Object.keys(features || {})
      const [root, ...parts] = ids
      if (
        root !== msg.patch.look ||
        !parts.length ||
        parts.length > costumeLimit ||
        ids.some((id) => !/^[a-f0-9-]{36}$/i.test(id) || features[id]?.uuid !== id) ||
        features[root].type !== 'group' ||
        features[root].groupId ||
        parts.some((id) => features[id].type !== 'collectible-model' || features[id].groupId !== root)
      )
        return this.sendPatchError(client, msg, 'Invalid look.')
      // Keep all placements under the same row lock, even if the editor disconnects.
      let saved = false
      await Parcel.edit(msg.parcelId, (target) => {
        if (ids.some((id) => target.getFeatureByUuid(id))) throw Error('Look already exists')
        target.cleanNullFeatures()
        target.content.features.push(...ids.map((id) => features[id]))
        saved = true
      })
      if (!saved) return this.sendPatchError(client, msg, 'Parcel no longer exists.')
      await this.publishShardMessage({ type: 'look', payload: { parcelId: msg.parcelId, ids, sender: client.id } })
      client.send({ type: 'look-saved', parcelId: msg.parcelId, uuid: root })
      return
    }
    this.publishShardMessage({
      type: 'patchCreate',
      payload: {
        parcelId: msg.parcelId,
        patch: msg.patch,
        sender: client.id,
      },
    })
  }

  private async handleDeleteFeature(client: StatefulGridClient, msg: DeleteFeatureMessage) {
    if (typeof msg.currentParcelId !== 'number') return
    if (typeof msg.parcelId !== 'number') return
    const authFeatureResult = await authFeature(msg.parcelId, msg.featureUuid, msg.currentParcelId, client.user)
    if (!authFeatureResult) return

    const patch: PatchMessage = {
      type: 'patch',
      parcelId: msg.parcelId,
      patch: { features: { [msg.featureUuid]: null } },
    }

    this.publishShardMessage({
      type: 'patchCreate',
      payload: {
        parcelId: patch.parcelId,
        patch: patch.patch,
        sender: client.id,
      },
    })

    sendNerfLogToSlack(authFeatureResult, client.user?.wallet || '<no-wallet>')
  }

  private async saveBook(client: StatefulGridClient, parcel: ParcelAuthRef, book: GuestBookRecord, value: any) {
    const { id: parcelId } = parcel
    const { uuid } = book
    if (!uuid) return
    const wallet = client.user?.wallet?.toLowerCase()
    const reject = (error: string) => client.send({ type: 'patch-error', parcelId, patch: {}, error })
    if (!wallet || client.user?.suspended) return reject('Sign in to update the guestbook.')

    let entry = null
    if (value?.reset === true) {
      const role = await this.authParcel(parcel, client.user)
      if (role !== 'Owner' && role !== 'Collaborator') return reject('Only parcel owners and collaborators can reset the guestbook.')
    } else {
      // Older clients send the whole book. Never trust entries for other wallets.
      const signature = value?.signature ?? value?.signatures?.[wallet]
      if (typeof signature !== 'string' || !signed(guestMessage(parcelId, book.signature_text), wallet, signature)) return reject('Invalid guestbook signature.')
      entry = { [wallet]: signature }
    }

    const saved = await Parcel.updateBook(parcelId, uuid, entry)
    if (!saved) return reject('Could not save the guestbook.')
    client.send({ type: 'patch-state', parcelId, patch: { [uuid]: saved } })
    await this.publishShardMessage({ type: 'guestbook', payload: { parcelId, uuid, sender: client.id } })
  }

  private async handlePatchState(client: StatefulGridClient, msg: PatchStateMessage) {
    if (typeof msg.parcelId != 'number') return

    const parcel = await this.getParcel(msg.parcelId)
    if (!parcel || !msg.patch) return

    const showboxKeys = Object.keys(msg.patch).filter((k) => k === '__showbox_live' || (msg.patch![k] as any)?.live !== undefined)
    if (showboxKeys.length) {
      const user = client.user as (VoxelsUser & { guest_pass?: string; parcel_id?: number }) | null
      let allowed = !!user?.guest_pass && user?.parcel_id === msg.parcelId
      if (!allowed && user?.wallet) {
        const auth = await this.authParcel(parcel, user)
        allowed = auth === 'Owner' || auth === 'Moderator' || auth === 'Collaborator'
      }
      if (!allowed) {
        for (const k of showboxKeys) delete (msg.patch as any)[k]
      }
    }

    const broadcastResult: Record<string, unknown> = {}
    for (const [uuid, value] of Object.entries(msg.patch)) {
      if (uuid === '__showbox_live') {
        broadcastResult[uuid] = value
        continue
      }
      const feature = (await this.getFeature(parcel, uuid)) as any
      if (feature?.type === 'guest-book') {
        await this.saveBook(client, parcel, feature, value)
      } else if (feature) {
        broadcastResult[uuid] = value
      }
    }

    if (Object.keys(broadcastResult).length) {
      this.publishShardMessage({
        type: 'patchStateCreate',
        payload: {
          parcelId: msg.parcelId,
          patch: broadcastResult,
          sender: client.id,
        },
      })
    }
  }

  private broadcastGridMessage(parcelId: number, sender: string | null, msg: GridMessage) {
    this.forEachClientInParcel('broadcastGridMessage', parcelId, (client) => {
      if (client.id !== sender) {
        client.send(msg)
      }
    })
  }
}

async function sendParcelState(client: StatefulGridClient, parcelId: number, state: Record<string, unknown>) {
  if (Object.keys(state).length) {
    client.send({
      type: 'patch-state',
      parcelId,
      patch: state,
    })
  }
}
