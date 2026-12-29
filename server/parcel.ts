import 'babylonjs' // BABYLON
import { EventEmitter } from 'events'
import type { PoolClient } from 'pg'
import { ParcelUser } from '../common/helpers/parcel-helper'
import { HTTP2WSBaseURL, isValidUrl, imageDraft } from '../common/helpers/utils'
import { ParcelKind, ParcelRecord, ParcelSettings } from '../common/messages/parcel'
import { getBufferFromVoxels, getFieldShape } from '../common/voxels/helpers'
import { isCommonParcel, isSecurityTeamParcel, isTestIsland } from './lib/helpers'
import log from './lib/logger'
import { getContract } from './lib/utils'
import { ground, white } from './parcel-builder'
import db from './pg'

import { bbox } from '@turf/turf'
import { SUPPORTED_CHAINS } from '../common/helpers/chain-helpers'
import { FeatureRecord, FeatureType } from '../common/messages/feature'
import { readNftUrl, TEZOS_CHAIN_ID } from '../common/helpers/nft-url'
import { isUgcTextureUrl } from '../common/helpers/parcel-compile'
const DEGREES_TO_METRES = 100

// query builder - optimized to prevent full table scan on avatars
const loadQuery = (where = 'p.id = $1') => {
  return `
    SELECT
      p.id,
      y2 - y1 as height,
      p.token,
      p.address,
      p.minted,
      p.kind,
      p.name,
      p.visible,
      content,
      p.geometry_json as geometry,
      CAST (distance_to_center as double precision),
      CAST (distance_to_closest_common as double precision),
      CAST (distance_to_ocean as double precision),
      p.island,
      suburbs.name as suburb,
      p.x1,
      p.x2,
      y1,
      y2,
      p.z1,
      p.z2,
      memoized_hash as hash,
      (select jsonb_agg(
        coalesce((select to_jsonb(a) from (select id, name, owner, created_at from avatars where lower(owner) = lower(pu.wallet) limit 1) a), jsonb_build_object('owner', lower(pu.wallet)))
        || jsonb_build_object('role', pu.role)
      ) from parcel_users pu where pu.parcel_id = p.id) as parcel_users,
      is_common,
      lightmap_url,
      label,
      p.description,
      p.owner,
      p.settings,
      p.sandbox
    FROM
      properties p
    left join suburbs on suburbs.id = p.suburb_id
    WHERE
      ${where}
  `
}

export interface ParcelEventEmitter {
  on(event: 'metaUpdate', listener: (parcelId: number) => void): this
  on(event: 'scriptUpdate', listener: (parcelId: number) => void): this

  emit(event: 'metaUpdate', parcelId: number): boolean
  emit(event: 'scriptUpdate', parcelId: number): boolean
}

class ParcelEventEmitterInternal extends EventEmitter implements ParcelEventEmitter {
  constructor() {
    super()
  }
}

export const PARCEL_EVENT_EMITTER: ParcelEventEmitter = new ParcelEventEmitterInternal()

export class ParcelRef {
  id: number
  name: string
  description: string
  hash: string
  island: string
  kind: ParcelKind = 'plot'
  suburb: string
  owner: string
  parcel_users: ParcelUser[] | null
  settings: ParcelSettings
  is_common: boolean // needed for parcel_auth
  sandbox: boolean

  lightmap_url: string | null

  constructor(row: any) {
    this.id = row.id
    this.name = row.name
    this.description = row.description
    this.suburb = row.suburb
    this.kind = row.kind
    this.hash = row.hash
    this.island = row.island
    this.owner = row.owner
    this.parcel_users = row.parcel_users
    this.settings = row.settings
    this.lightmap_url = row.lightmap_url
    this.is_common = row.is_common
    this.sandbox = !!row.sandbox
  }
}

export type ParcelSaveOptions = {
  snapshotName?: string
}

export abstract class AbstractParcel implements ParcelRef {
  id!: number
  spaceId: string | undefined
  height!: number
  address!: string
  geometry: any
  content!: Record<string, any>
  owner!: string
  kind: ParcelKind = 'plot'
  parcel_users!: ParcelUser[] | null
  description!: string
  lightmap_url!: string | null
  name!: string
  suburb!: string
  island!: string
  features: any
  minted!: boolean
  visible!: boolean
  label!: string
  updated_at: any
  minted_at: any
  hash!: string
  x1!: number
  y1!: number
  z1!: number
  x2!: number
  y2!: number
  z2!: number
  vm: any
  is_common = false
  settings!: ParcelSettings
  sandbox = false
  // feature uuid -> nft image url, joined from the nfts table. never written into content
  nfts?: Record<string, string>

  constructor(row: any) {
    if (row) {
      Object.assign(this, row)
      this.sandbox = !!row.sandbox
    }
  }

  get fieldShape(): [number, number, number] {
    return getFieldShape(this)
  }

  get voxels(): string {
    return this.content && this.content.voxels ? this.content.voxels : ''
  }

  set voxels(voxelsStringified: string) {
    if (!this.content) {
      this.content = {}
    }
    this.content.voxels = voxelsStringified
  }

  loadField() {
    return getBufferFromVoxels(this)
  }

  getFeatureByUuid(uuid: string): FeatureRecord | undefined {
    return this.content && Array.isArray(this.content.features) && this.content.features.find((f: FeatureRecord | null) => f && f?.uuid === uuid)
  }

  getFeaturesByType<T extends FeatureType>(type: T): (FeatureRecord & { type: T })[] {
    return (this.content && this.content.features && this.content.features.filter((f: FeatureRecord | null) => f && f?.type === type)) || []
  }

  get ownedByCorporation() {
    return this.owner === process.env.CREATOR_ADDRESS || this.owner === process.env.OWNER_ADDRESS
  }

  get min() {
    return new BABYLON.Vector3(Math.round(this.bbox[0] * DEGREES_TO_METRES), 0, Math.round(this.bbox[1] * DEGREES_TO_METRES))
  }

  get max() {
    return new BABYLON.Vector3(Math.round(this.bbox[2] * DEGREES_TO_METRES), this.height, Math.round(this.bbox[3] * DEGREES_TO_METRES))
  }

  get bounds() {
    return new BABYLON.BoundingBox(this.start, this.end)
  }

  get bbox() {
    return bbox(this.geometry)
  }

  get start() {
    return new BABYLON.Vector3(Math.round(this.bbox[0] * 100), 0, Math.round(this.bbox[1] * 100))
  }

  get end() {
    return new BABYLON.Vector3(Math.round(this.bbox[2] * 100), this.height, Math.round(this.bbox[3] * 100))
  }

  // get x1 () { return Math.round(this.bbox[0] * 100) }
  // get y1 () { return 0 }
  // get z1 () { return Math.round(this.bbox[1] * 100) }

  // get x2 () { return Math.round(this.bbox[2] * 100) }
  // get y2 () { return this.height }
  // get z2 () { return Math.round(this.bbox[3] * 100) }

  // get resolution () {
  //   return [this.width, this.height, this.depth]
  // }

  _justGotMinted = false // Should we automatically set visible = true on the next save()?

  get defaultMaterial() {
    let mt = ground
    switch (this.island) {
      case 'Igloo':
        mt = 2 // glass for igloo;
        break
      case 'Scarcity':
        mt = 16 // Scarcity uses a default tileset; #15 is a black rock
        break
      case 'Flora':
        mt = 16 // Flora uses a default tileset; #16 is a greenish tile
        break
      case 'Pastel':
        mt = 3 // Pastel uses a solid (no black lines at edges) tile
        break
      default:
        break
    }
    return mt
  }

  get defaultGroundMaterial() {
    return this.island === 'Pastel' ? white : ground
  }

  get summary() {
    return {
      id: this.id,
      hash: this.hash,
      features: this.allFeatures,
      nfts: this.nfts,
      settings: this.settings,
      voxels: this.voxels,
      owner: this.owner,
      lightmap_url: this.lightmap_url,
      parcel_users: this.parcel_users,
      description: this.description,
      name: this.name,
      label: this.label,
      address: this.address,
      suburb: this.suburb,
      island: this.island,
      x1: this.x1,
      y1: this.y1,
      z1: this.z1,
      x2: this.x2,
      y2: this.y2,
      z2: this.z2,
      tileset: this.content && this.content.tileset,
      brightness: this.content && this.content.brightness,
      palette: this.content && this.content.palette,
      vox: this.content && this.content.vox,
      is_common: this.is_common,
      visible: this.visible,
      kind: this.kind,
      sandbox: this.sandbox,
    }
  }

  get privateSummary() {
    return Object.assign({}, this.summary, {
      features: this.allFeatures,
    })
  }

  get allFeatures() {
    // For grid worker performance: if parcel has content, use its features
    // Otherwise fall back to generating outline (expensive operation)
    if (this.content && this.content.features) {
      return this.content.features
    }

    // Only generate outline if absolutely necessary
    // This is expensive (~500ms) due to voxel generation
    return
  }

  setContent(content: Record<string, any>) {
    // remove legacy content.settings
    delete content.settings

    if (this.content) {
      Object.assign(this.content, content)
    } else {
      this.content = content
    }
  }

  async queryContract(): Promise<AbstractParcel> {
    const contract = await getContract('parcel', SUPPORTED_CHAINS['eth'])
    const exists = await contract.exists(this.id)
    const minted = exists || isCommonParcel(this) || isTestIsland(this)
    const owner = exists && !isSecurityTeamParcel(this) ? await contract.ownerOf(this.id) : this.owner
    if (minted === this.minted && owner?.toLowerCase() === this.owner?.toLowerCase()) return this

    this._justGotMinted = exists && !this.minted
    this.minted = minted
    this.owner = owner
    if (this._justGotMinted) {
      await this.save()
    } else {
      // A transfer must not overwrite a build edited during the contract lookup.
      await db.query('embedded/update-parcel-owner', 'update properties set owner = $1, minted = $2, updated_at = now() where id = $3', [owner, minted, this.id])
    }
    this.broadcastMeta()
    return this
  }

  async reload(orphan?: Parcel) {
    if (orphan) {
      // todo - do some optimisations to not requery from the database
    }

    const result = await db.query('embedded/get-parcel', loadQuery(), [this.id])

    Object.assign(this, result.rows[0])
  }

  cleanNullFeatures() {
    if (!this.content) {
      this.content = {}
    }
    this.content.features = this.content.features?.filter((f: any) => !!f) || []
  }

  public abstract save(): Promise<boolean>

  broadcastMeta() {
    PARCEL_EVENT_EMITTER.emit('metaUpdate', this.id)
  }

  broadcastParcelScriptUpdate() {
    PARCEL_EVENT_EMITTER.emit('scriptUpdate', this.id)
  }

  async revert(parcelVersionId: number) {
    const response = await db.query('embedded/get-parcel-version-content', `select content from property_versions where id = $1 and parcel_id = $2`, [parcelVersionId, this.id])

    if (!response?.rows[0]?.content) {
      return { success: false }
    }

    this.content = response.rows[0].content
    delete this.content.settings
    if (!(await this.save())) return { success: false }

    this.broadcastMeta()
    return { success: true }
  }

  /**
   * This is the code to programmatically set a `label` to a parcel in teh database
   * For example: 'Gallery', 'bar', 'hotel'...
   * This label is then used to make map icons or to sort parcels.
   */
  async updateLabel(label: string): Promise<boolean> {
    const isValidLabel = (label: string | undefined) => {
      if (label) {
        let valid = false

        labelSets
          .map((w) => w.name)
          .forEach((word) => {
            if (word.toLowerCase() === label.toLowerCase()) {
              valid = true
            }
          })

        return valid
      } else {
        return true
      }
    }

    if (!isValidLabel(label)) {
      return false
    }
    this.label = label

    const r = await db.query('embedded/update-parcel-label', `update properties set label=$1 where id=$2 returning id`, [this.label, this.id])
    return !!r?.rows[0]?.id
  }

  async updateParcelUsers(body: any): Promise<{ success: boolean; error?: string }> {
    const parcel_users: ParcelUser[] = body.parcel_users ?? []
    /**
     * What this function does is compare the old list of wallets with the new one;
     * if a wallet is not present in the new list but present in the old list, we deleted it.
     */
    const findMissingWalletInNewParcelUsersList = () => {
      return (this.parcel_users?.filter((previousRole) => !parcel_users.find((u) => u.owner.toLowerCase() == previousRole.owner.toLowerCase())) ?? []) as ParcelUser[]
    }
    const usersToBeRemovedFromParcel = findMissingWalletInNewParcelUsersList()

    const c = await db.connect()
    let success = true
    try {
      await c.query('BEGIN')
      // Begin a transaction so that if a query fails, we rollback the changes

      // remove all parcel_users associated to the parcel we want to update
      for (const r of usersToBeRemovedFromParcel) {
        await c.query(`delete from parcel_users where parcel_id=$1 and lower(wallet)=lower($2)`, [this.id, r.owner])
      }

      // Send an insert query for each new role.
      for (const r of parcel_users) {
        await c.query(
          `insert into
        parcel_users (parcel_id, wallet, role)
      values
        ($1, $2, $3)
      ON CONFLICT ON CONSTRAINT parcel_wallet_constraint
      DO
        UPDATE SET role = $3;`,
          [this.id, r.owner.toLowerCase(), r.role],
        )
      }

      await c.query('COMMIT')
    } catch (err: any) {
      await c.query('ROLLBACK') // ROLLBACK any changes if error
      success = false
    } finally {
      c.release()
    }
    if (!success) {
      return { success: false }
    }

    this.parcel_users = parcel_users

    this.broadcastMeta()

    return { success: true }
  }

  get location() {
    const z = Math.round(this.center[1] * 100)
    const x = Math.round(this.center[0] * 100)

    const e = x < 0 ? `${Math.abs(x)}W` : `${x}E`
    const n = z < 0 ? `${Math.abs(z)}S` : `${z}N`
    const u = this.y1 > 0 ? `${this.y1}U` : ''

    return [e, n, u].join(',')
  }

  get center() {
    return [(this.x2 + this.x1) / 200, (this.z2 + this.z1) / 200]
  }

  updateSettings(body: Partial<ParcelRecord['settings']> & Record<string, any>): { shouldUpdateMeta: boolean; shouldUpdateParcelScript: boolean } {
    let shouldUpdateMeta = false
    let shouldUpdateParcelScript = false
    const settings = body.settings || {}
    if ('sandbox' in body) {
      this.sandbox = !!body.sandbox
      shouldUpdateMeta = true
      shouldUpdateParcelScript = true
    }

    if ('hosted_scripts' in body) {
      this.settings.hosted_scripts = !!body.hosted_scripts
      shouldUpdateParcelScript = true
    }

    if ('script_host_url' in body) {
      const script_host_url = body.script_host_url
      if (script_host_url && isValidUrl(script_host_url)) {
        const url = HTTP2WSBaseURL(script_host_url)
        this.settings.script_host_url = url
        shouldUpdateParcelScript = true
      }
    }

    return { shouldUpdateMeta, shouldUpdateParcelScript }
  }
}

export type ParcelAuthRef = ParcelRef | AbstractParcel

// Automatically sets visible = true if the parcel _justGotMinted.
export default class Parcel extends AbstractParcel {
  distance_to_center!: number
  distance_to_closest_common!: number
  distance_to_ocean!: number

  constructor(row: any) {
    super(row)
    this.spaceId = undefined
  }

  // Builders on different grid servers can edit the same parcel at once.
  static async edit(id: number, apply: (parcel: Parcel) => void) {
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query('SELECT id, content, x1, y1, z1, x2, y2, z2 FROM properties WHERE id = $1 FOR UPDATE', [id])
      if (rows[0]) {
        const parcel = new Parcel(rows[0])
        apply(parcel)
        parcel.cleanNullFeatures()
        await parcel.createNewParcelVersion(false, undefined, client)
        await client.query('UPDATE properties SET content = $1::json, memoized_hash = md5($1::json::text), updated_at = now() WHERE id = $2', [JSON.stringify(parcel.content), id])
      }
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }
  }

  public override async save(options?: ParcelSaveOptions): Promise<boolean> {
    this.cleanNullFeatures()

    if (this._justGotMinted) this.sandbox = this.island !== 'Texas'

    await this.createNewParcelVersion(false, options?.snapshotName)

    const client = await db.connect()

    try {
      await client.query('BEGIN')

      await client.query(
        `
      UPDATE
        properties p
      SET
        content = $1::json,
        memoized_hash = md5($1::json::text),
        owner = $2,
        minted = $3,
        visible = $4,
        name = $5,
        settings = $6,
        lightmap_url = $7,
        description = $8,
        sandbox = $9,
        updated_at = NOW()
      WHERE
        id = $10
      `,
        [JSON.stringify(this.content), this.owner, this.minted, this.visible || this._justGotMinted, this.name, JSON.stringify(this.settings), this.lightmap_url, this.description, this.sandbox, this.id],
      )

      await client.query('COMMIT')

      // We only automatically set visible = true on the *transition from* unminted to minted
      this._justGotMinted = false
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }

    return true
  }

  public async refreshListedAt(): Promise<boolean> {
    if (!this.id) {
      return false
    }
    try {
      await db.query('embedded/update-parcel-listed', `Update properties set listed_at = NOW() where id = $1`, [this.id])
    } catch {
      return false
    }

    return true
  }

  /**
   * Save the current version of the parcel and set it as snapShot.
   *
   */
  async takeSnapshot() {
    return this.createNewParcelVersion(true)
  }

  /** Overwrite named pre-edit snapshot for sandbox sessions. Fail soft. */
  async ensureSandboxCheckpoint() {
    try {
      await db.query('embedded/delete-sandbox-checkpoint', `delete from property_versions where parcel_id = $1 and snapshot_name = $2`, [this.id, SANDBOX_CHECKPOINT])
      await this.createNewParcelVersion(true, SANDBOX_CHECKPOINT)
    } catch (e) {
      log.error('sandbox checkpoint failed', e)
    }
  }

  // will only create a new parcel version if isSnapshot or if the parcel hasn't been changed for 30 seconds
  // If a version record is created, its snapshot_name will be set to snapshotName, or to the parcel name if that is undefined.
  private async createNewParcelVersion(isSnapshot: boolean, snapshotName?: string, client?: PoolClient) {
    const result = await db.query(
      'embedded/insert-parcel-version',
      `
        INSERT INTO property_versions (parcel_id, content, name, created_at, updated_at, is_snapshot, snapshot_name, content_hash)
        SELECT $1::integer,
               content,
               name,
               now(),
               now(),
               $2::bool,
               coalesce($3, name),
               digest(coalesce(content::text, 'content'), 'sha1')
        FROM properties
        WHERE id = $1
        AND ( properties.updated_at < NOW() - interval '30 seconds' OR $2::bool )
        RETURNING id
      `,
      [this.id, isSnapshot, snapshotName],
      client,
    )
    return { success: !!result?.rows[0]?.id, id: result?.rows[0]?.id }
  }

  static async loadRef(id: number): Promise<ParcelRef | null> {
    const result = await db.query(
      'embedded/get-parcel-full-ref',
      `select properties.id, properties.kind, properties.name, description, island, memoized_hash as hash, owner,
      (select jsonb_agg(
        coalesce((select to_jsonb(a) from (select id, name, owner, created_at from avatars where lower(owner) = lower(pu.wallet) limit 1) a), jsonb_build_object('owner', lower(pu.wallet)))
        || jsonb_build_object('role', pu.role)
      ) from parcel_users pu where pu.parcel_id = properties.id) as parcel_users,
       is_common, suburbs.name as suburb, settings, lightmap_url, sandbox from properties
       left join suburbs on suburbs.id = properties.suburb_id
       where properties.id=$1`,
      [id],
    )
    if (!result.rows[0]) {
      return null
    }
    return new ParcelRef(result.rows[0])
  }

  static async load(id: number): Promise<Parcel | null> {
    const result = await db.query('embedded/get-parcel', loadQuery(), [id])

    if (!result?.rows[0]) {
      return null
    }

    return new Parcel(result.rows[0])
  }

  static async loadMany(ids: number[]): Promise<Parcel[]> {
    const result = await db.query('embedded/get-parcels-many', loadQuery('p.id = any($1)'), [ids])
    return (result?.rows || []).map((row: any) => new Parcel(row))
  }

  static async loadXYZ(id: number): Promise<Pick<Parcel, 'address' | 'x1' | 'x2' | 'id' | 'y1' | 'y2' | 'z1' | 'z2'> | null> {
    const result = await db.query(
      'embedded/get-parcel-xyz',
      `
    select
      id,
      address,
      p.x1,
      p.x2,
      y1,
      y2,
      p.z1,
      p.z2
      from
      properties p
      where
      id = $1
    `,
      [id],
    )
    if (!result?.rows[0]) {
      return null
    }
    return new Parcel(result.rows[0])
  }

  static async getState(id: number): Promise<Record<string, unknown> | null> {
    const result = await db.query(
      'embedded/get-parcel-state',
      `
      SELECT state FROM properties WHERE id = $1
    `,
      [id],
    )

    const row = result.rows[0]
    return (row && row.state) || null
  }

  static async patchState(id: number, patch: Record<string, unknown>) {
    return db.query('embedded/patch-parcel-state', `UPDATE properties SET state = (coalesce(state::jsonb, '{}') || $2::jsonb)::json WHERE id = $1`, [id, patch])
  }

  // Merge under the database row lock. Only an authorized reset passes null.
  static async updateBook(id: number, uuid: string, signature: Record<string, string> | null) {
    const result = await db.query(
      'embedded/update-guest-book',
      `UPDATE properties SET state = jsonb_set(coalesce(state::jsonb, '{}'), ARRAY[$2::text], jsonb_build_object(
         'signatures', CASE WHEN $3::jsonb IS NULL THEN '{}'::jsonb
                            WHEN json_typeof(state -> $2 -> 'signatures') = 'object' THEN (state -> $2 -> 'signatures')::jsonb || $3::jsonb
                            ELSE $3::jsonb END,
         'revision', coalesce((state -> $2 ->> 'revision')::bigint, 0) + 1
       ))::json WHERE id = $1 RETURNING state -> $2 AS book`,
      [id, uuid, signature],
    )
    return result.rows[0]?.book
  }
}

const SANDBOX = 'sandbox'
const SANDBOX_CHECKPOINT = 'sandbox-checkpoint'
/* icon name , list of words to search, list of words to exclude (optional)*/
const labelSets: {
  name: string
  include: string[]
  exclude?: string[]
}[] = [
  { name: 'gallery', include: ['gallery', 'art', 'museum', 'exhibition'] },
  { name: 'club', include: ['club', 'dance', 'disco', 'boogie'] },
  { name: 'bar', include: ['bar', 'beer', 'drink'] },
  { name: 'teleports', include: ['teleport', 'portal'] },
  { name: 'library', include: ['library', 'book'] },
  { name: 'park', include: ['park', 'garden', 'forest'] },
  { name: 'animal', include: ['animal', 'zoo', 'pet', 'cat'] },
  { name: 'shops', include: ['shop', 'store', 'market'] },
  { name: 'scenic', include: ['scenic', 'views', 'landmark', 'tourist'] },
  { name: 'beach', include: ['beach', 'sand', 'waves'], exclude: [SANDBOX, 'wizards'] },
  { name: 'factory', include: ['factory', 'usine', 'manufacturing'] },
  { name: 'sports', include: ['activities', 'soccer', 'rugby', 'sport', 'tennis', 'badminton', 'swimming', 'olympic', 'sports'] },
  { name: 'rest', include: ['bed', 'rest', 'hotel', 'appartment', 'home'] },
  { name: 'education', include: ['education', 'university', 'school', 'college'] },
  { name: 'game', include: ['games', 'arcade'] },
  { name: 'music', include: ['music', 'live'] },
  { name: 'money', include: ['bank', 'finance', 'auction'] },
  { name: 'concert', include: ['concert', 'sing', 'record'] },
  { name: 'food', include: ['restaurant', 'coffee', 'pizza', 'food', 'burger', 'sushi', 'breakfast'] },
  { name: 'theater', include: ['theater', 'theatre'] },
]

// paint known nft-images without a client round trip to nft.json. misses are left for the client
export async function nftImages(parcels: Parcel[]) {
  const wanted: { p: Parcel; uuid: string; chain: number; contract: string; token: string }[] = []
  for (const p of parcels) {
    for (const f of (p.allFeatures || []) as any[]) {
      if (f?.type !== 'nft-image' || imageDraft(f.draft) || isUgcTextureUrl(f.url)) continue
      const nft = readNftUrl(f.url)
      if (nft && f.uuid) wanted.push({ p, uuid: f.uuid, chain: nft.chain, contract: nft.chain === TEZOS_CHAIN_ID ? nft.contract : nft.contract.toLowerCase(), token: nft.token })
    }
  }
  if (!wanted.length) return
  try {
    const r = await db.query(
      'embedded/get-nft-images',
      `select chain_id, contract, token_id, immutable->>'image_url' as image_url from nfts
       where (chain_id, contract, token_id) in (select * from unnest($1::int[], $2::text[], $3::text[]))`,
      [wanted.map((w) => w.chain), wanted.map((w) => w.contract), wanted.map((w) => w.token)],
    )
    const urls = new Map<string, string>(r.rows.map((row: any) => [`${row.chain_id}:${row.contract}:${row.token_id}`, row.image_url]))
    for (const w of wanted) {
      const url = urls.get(`${w.chain}:${w.contract}:${w.token}`)
      if (url) w.p.nfts = { ...w.p.nfts, [w.uuid]: url }
    }
  } catch (e) {
    log.error('nft images failed', e)
  }
}
