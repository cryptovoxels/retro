import { Costume, CostumeAttachment, costumeLimit, costumeParts } from '../common/messages/costumes'
import { placeWearable } from '../common/helpers/utils'
import { app } from '../web/src/state'
import { voxImporter } from '../common/vox-import/vox-import'
import type Avatar from './avatar'

export interface AttachmentWithMesh extends CostumeAttachment {
  mesh?: BABYLON.Mesh
  load?: number
}

export class AvatarAttachmentManager {
  skeleton: BABYLON.Skeleton | null
  attached: BABYLON.Mesh[] = []
  visible = true
  abortController = new AbortController()
  costume: Costume | null = null
  costume_id: number | null = null
  attachments: Array<AttachmentWithMesh> = []

  constructor(
    private scene: BABYLON.Scene,
    private avatar: Avatar,
    private readonly avatarViewDistance: number,
    private readonly isVrm = false,
  ) {
    this.skeleton = avatar.skeleton
  }

  get wallet() {
    return this.avatar.wallet
  }

  dispose() {
    if (this.attached) {
      this.attached.forEach((a) => a.dispose(false, true))
    }
    if (this.attachments) {
      this.attachments.length = 0
    }
    this.abortController.abort('ABORT: disposing AvatarAttachmentManager')
  }

  /**
   * Gets the costume of the avatar from the db.
   * If isUser, the costume is already stored in app state, and won't fetch it.
   * @see /web/src/state.ts
   */
  async loadCostume(costume?: Costume, costumeId?: number) {
    // VRMs already include their outfit. Keep parcel try-ons separate.
    if (this.isVrm) return
    if (costume) return this.generateCostume(costume)
    this.abortController.abort()
    this.abortController = new AbortController()
    const { signal } = this.abortController
    if (!costumeId && this.avatar.isUser) {
      const state = await app.getState()
      if (!signal.aborted) this.generateCostume(state.costume)
      return
    }
    const id = costumeId ?? this.costume_id
    const url = id ? `${process.env.API}/costumes/${id}` : `${process.env.API}/avatars/${this.wallet}/costume.json`
    try {
      const r = await fetch(url, { signal })
      if (!r.ok) return
      const data = await r.json()
      if (!signal.aborted && data.success && data.costume) this.generateCostume(data.costume)
    } catch {
      return
    }
  }

  /**
   * Generate the given costume
   * @param {Object} costume the costume to generate
   * @see /web/src/state.ts
   * @returns {void} void
   */
  generateCostume(costume?: Costume, preview = false) {
    this.abortController.abort()
    this.abortController = new AbortController()
    this.costume = costume ?? null

    // Clear the preview skin when restoring an avatar without a costume.
    this.avatar.setSkin(costume?.skin || '')

    this.costume_id = costume?.id || null
    this.attachments = costumeParts(costume?.attachments?.slice(0, costumeLimit))
    this.avatar.isUser && !preview && app.setState({ costume: costume })
    this.loadAttachments()
  }

  /**
   * Iterates through this.attachments and generates all the attachments on the avatar.
   * @returns {void} void
   */
  async loadAttachments() {
    const signal = this.abortController.signal
    if (this.attached) {
      this.attached.forEach((a) => a.dispose(false, true))
    }
    this.attached = []

    for (const attachment of this.attachments.slice()) {
      if (signal.aborted) return
      try {
        await this.loadAttachment(attachment)
      } catch (e) {
        if (signal.aborted) return
        console.error(`Error loading attachment ${attachment.wid}`, e)
      }
    }
  }

  loadAttachment = async (attachment: AttachmentWithMesh) => {
    const signal = this.abortController.signal
    const name = attachment.bone
    if (!this.skeleton) {
      return
    }
    const boneName = this.skeleton.bones.find((b) => b.name.toLowerCase() === name.toLowerCase())?.name ?? name
    const index = this.skeleton.getBoneIndexByName(boneName)

    if (index == -1) {
      console.log(`Bad bone name ${name}`)
      return
    }

    const bone = this.skeleton.bones[index]

    if (!attachment.wid) {
      return
    }

    const url = `/api/collectibles/${attachment.wid}/vox`

    const load = (attachment.load = (attachment.load ?? 0) + 1)
    const mesh = await voxImporter().import(url, { invertX: false, signal })
    if (signal.aborted || attachment.load !== load || !this.attachments.includes(attachment)) {
      mesh.dispose(false, true)
      return
    }
    mesh.name = 'wearable'

    this.attached.push(mesh)
    attachment['mesh'] = mesh

    if (bone && this.avatar.avatarMesh) {
      mesh.attachToBone(bone, this.avatar.avatarMesh)
    }
    mesh.isPickable = false
    mesh.metadata = {
      parcel: null,
      isAvatarPart: true,
    }

    mesh.addLODLevel(this.avatarViewDistance, null)

    placeWearable(mesh, attachment)

    if (!this.visible) {
      mesh.setEnabled(false)
    }
  }

  refreshSingleAttachment(wid: string) {
    const attachment = this.getAttachmentByWid(wid)
    if (!attachment) return
    this.detach(attachment)
    this.loadAttachment(attachment).catch(() => {})
  }

  getAttachmentByWid(wid: string): AttachmentWithMesh | null {
    // A temporary try-on can have the same id as an equipped wearable.
    for (let i = this.attachments.length - 1; i >= 0; i--) {
      if (this.attachments[i].wid === wid) return this.attachments[i]
    }
    return null
  }

  wear = (attachment: CostumeAttachment) => {
    if (typeof attachment.wid !== 'string') {
      return
    }
    this.attachments.push(attachment)
    this.refreshSingleAttachment(attachment.wid)
  }

  remove = (wid: string) => {
    const wearable = this.getAttachmentByWid(wid)
    if (!wearable) return

    this.attachments.splice(this.attachments.indexOf(wearable), 1)
    this.detach(wearable)
  }

  private detach(wearable: AttachmentWithMesh) {
    const mesh = wearable.mesh
    if (!mesh) return
    const index = this.attached.indexOf(mesh)
    if (index >= 0) this.attached.splice(index, 1)
    mesh.dispose(false, true)
    wearable.mesh = undefined
  }

  hideAllWearables() {
    this.visible = false
    this.attached.forEach((m) => m.setEnabled(false))
  }

  showAllWearables() {
    this.visible = true
    this.attached.forEach((m) => m.setEnabled(true))
  }
}
