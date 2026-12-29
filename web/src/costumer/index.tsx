import { createEngine } from '../../../common/helpers/utils'
import { Component, createRef } from 'preact'
import { app } from '../../src/state'
import Avatar from './avatar'
import { BoneNames, Costume, CostumeAttachment, costumeLimit, costumeParts } from '../../../common/messages/costumes'

export type Attachment = Omit<CostumeAttachment, 'wid'> & {
  wid?: string
  wearable?: { id: string; name: string }
}
import { debounce, isEqual, sortBy } from 'lodash'
import { Editor } from './editor'
import { PanelType } from '../../src/components/panel'
import { route } from 'preact-router'
import { clearCostumes, downloadVrm, fetchParams, mirrorFit, part, pending, saveCostume, setupGizmos, setupScene, wearCostume } from './utils'
import cachedFetch from '../helpers/cached-fetch'
import { Wearable } from './wearable'
import Redirect from '../../src/components/redirect'
import WearableSelector from './wearable-selector'
import WearableIcon from '../components/wearable-icon'

if (process.env.NODE_ENV === 'development') {
  // Must use require here as import statements are only allowed to exist at top-level.
  require('preact/debug')
}

const ContentType = 'application/json'

interface Props {
  costumeId?: string
}

interface State {
  loading: boolean
  attachmentIdx: number | null
  costumes?: Array<Costume>
  avatarCostumeId?: number
  ctxMenu: { id: number; x: number; y: number } | null
  navOpen: boolean
  unowned: string[]
}

export default class Costumer extends Component<Props, State> {
  private resizeObserver: ResizeObserver | null = null
  private engine: BABYLON.Engine | null = null
  private scene: BABYLON.Scene | null = null
  private gizmoManager: BABYLON.GizmoManager | null = null
  private editor = createRef()
  private canvas: HTMLCanvasElement | null = null
  private saving = Promise.resolve(true)
  private dirty = new Map<number, Costume>()

  state: State = {
    attachmentIdx: null,
    loading: true,
    ctxMenu: null,
    navOpen: true,
    unowned: [],
  }

  // A direct link can mount before the signed-in player's canvas exists.
  private mountCanvas = (canvas: HTMLCanvasElement | null) => {
    this.canvas = canvas
    if (canvas) void this.start(canvas)
  }

  private async start(canvas: HTMLCanvasElement) {
    const engine = await createEngine(canvas, { stencil: true })
    if (this.canvas !== canvas) {
      engine.dispose()
      return
    }

    this.engine = engine
    this.resizeObserver = new ResizeObserver(() => this.engine?.resize())
    this.resizeObserver.observe(canvas)
    this.scene = setupScene(canvas, engine, this.onClick)

    this.gizmoManager = setupGizmos(this.scene, this.onDragEnd)

    this.fetch().then((avatarCostumeId) => {
      if (this.canvas !== canvas) return
      if (!this.props.costumeId && avatarCostumeId) {
        route(`/costumer/${avatarCostumeId}`, true)
      }
      this.engine?.runRenderLoop(() => {
        this.scene?.render()
      })
    })
  }

  componentWillUnmount() {
    this.throttledUpdate.flush()
    this.resizeObserver?.disconnect()
    this.gizmoManager?.dispose()
    this.scene?.dispose()
    this.engine?.dispose()
    this.scene = null
    this.engine = null
  }

  componentDidUpdate(prevProps: Props) {
    if (!isEqual(this.props.costumeId, prevProps.costumeId)) {
      this.throttledUpdate.flush()
      this.setState({ attachmentIdx: null })
      this.forceUpdate()
    }

    if (this.state.attachmentIdx === null && this.gizmoManager) {
      this.gizmoManager.attachToMesh(null)
    }
  }

  onDragEnd = async () => {
    const trunc = (x: number) => Math.round(x * 1000) / 1000
    const degrees = (x: number) => Math.round((x * 1000 * 180) / Math.PI) / 1000

    if (!this.gizmoManager?.['_attachedMesh']) {
      throw new Error("onDragEnd: Can't find mesh attached to gizmo manager")
    }

    const mesh = this.gizmoManager['_attachedMesh']
    const editor = this.editor.current

    if (!editor) {
      throw new Error("onDragEnd: Can't find current editor")
    }

    const position = mesh.position.asArray().map(trunc)
    const rotation = (mesh.rotationQuaternion?.toEulerAngles() ?? mesh.rotation).asArray().map(degrees)
    const scaling = mesh.scaling.asArray().map(trunc)

    await editor.setStateAsync({ position, rotation, scaling })

    if (this.state.attachmentIdx === null) return
    const attachment = Object.assign({}, this.attachment, { position, rotation, scaling })
    await this.updateAttachment(this.state.attachmentIdx, attachment)
  }

  setSkin = async (skin: string) => {
    if (!this.costume) {
      return
    }

    this.editCostume({ ...this.costume, skin })
  }
  onClick = (mesh: BABYLON.AbstractMesh | undefined) => {
    if (mesh?.id === 'bonesphere' && mesh.metadata) {
      const boneName = String(mesh.metadata).toLowerCase()
      void this.addAttachmentForBone(boneName)
      return
    }
    if (!mesh) this.setState({ attachmentIdx: null })
  }

  addAttachmentForBone = (bone: string) => {
    if (!this.costume) return
    const b = bone.toLowerCase()
    const attachment: Attachment = { position: [0, 0, 0], rotation: [0, 0, 0], scaling: [0.5, 0.5, 0.5], bone: b }
    const attachments: Attachment[] = [...(this.costume.attachments || [])]
    if (attachments.length >= costumeLimit) return
    attachments.push(attachment)
    const idx = attachments.length - 1
    this.setState({ attachmentIdx: idx })
    this.replaceCostume({ ...this.costume, attachments: attachments as CostumeAttachment[] })
  }

  get opposite() {
    const a = this.attachment
    if (!a?.wid || !/^(left|right)/.test(a.bone)) return
    const bone = a.bone.replace(/^(left|right)/, (side) => (side === 'left' ? 'right' : 'left'))
    if (!this.costume?.attachments?.some((b) => b.wid === a.wid && b.bone === bone)) return bone
  }

  mirror = () => {
    const bone = this.opposite
    const a = this.attachment
    const attachments = this.costume?.attachments
    if (!bone || !a?.wid || !attachments || attachments.length >= costumeLimit) return
    const bones = this.scene?.getMeshByName('avatar')?.skeleton?.bones
    const from = bones?.find((b) => b.name === a.bone)
    const to = bones?.find((b) => b.name === bone)
    if (!from || !to) return app.showSnackbar('Wait for the avatar to load, then try again.', PanelType.Warning)
    const idx = attachments.length
    void this.updateAttachment(idx, { ...a, bone, ...mirrorFit(a, from, to) })
    this.setState({ attachmentIdx: idx })
  }

  onCanvasPointerMove = (ev: MouseEvent) => {
    if (!this.scene || !this.canvas) return
    const info = this.scene.pick(ev.offsetX, ev.offsetY, (m: BABYLON.AbstractMesh) => m.id == 'bonesphere')
    const hb = info?.hit && info.pickedMesh?.metadata ? String(info.pickedMesh.metadata) : null
    this.resetBoneSphereHighlights(hb)
  }

  onCanvasLeave = () => {
    this.resetBoneSphereHighlights(null)
  }

  resetBoneSphereHighlights(hoverBone: string | null) {
    this.bonespheres?.forEach((mesh: BABYLON.AbstractMesh) => {
      if (!mesh.material) {
        return
      }
      const mat = mesh.material as BABYLON.StandardMaterial
      const bone = mesh.metadata as string
      if (hoverBone && bone === hoverBone) {
        mat.emissiveColor.set(0.35, 0, 1)
      } else {
        mat.emissiveColor.set(0.75, 0.75, 0.78)
      }
    })
  }
  setActive = async () => {
    const costume = this.costume
    if (!costume || !(await this.flush())) return
    try {
      await wearCostume(costume)
      this.setState({ avatarCostumeId: costume.id })
      app.showSnackbar(`You're wearing ${costume.name || 'costume #' + costume.id}`, PanelType.Success, 4000)
    } catch {
      app.showSnackbar('Could not wear that costume', PanelType.Warning)
    }
  }

  deleteCostume = async (id?: number) => {
    const cid = id ?? this.props.costumeId
    const answer = confirm(`Are you sure you want to delete costume #${cid}?`)
    if (!answer || !(await this.flush())) {
      return
    }
    this.setState({ loading: true })
    fetch(`/api/costumes/${cid}`, { ...fetchParams, method: 'DELETE' })
      .then((response) => {
        if (!response.ok) throw new Error(response.status + ' ' + response.statusText)
        return response.json()
      })
      .then((data) => {
        if (!data.success) throw new Error('Could not delete costume')
      })
      .then(clearCostumes)
      .then(() => this.fetch())
      .then((costumeID) => {
        app.showSnackbar('Costume deleted', PanelType.Info)
        route(costumeID ? `/costumer/${costumeID}` : `/costumer/`, true)
      })
      .catch((err) => {
        app.showSnackbar('Could not delete costume, internal error', PanelType.Warning)
        throw err
      })
      .finally(() => {
        this.setState({ loading: false })
      })
  }

  createCostume = async (costume: Event | null | Partial<Costume>) => {
    if (!(await this.flush())) return
    if (!costume || costume instanceof Event) {
      let id = 1

      if (this.state.costumes) {
        const numbers = this.state.costumes.map((c) => parseInt(`${c.name}`.split('-')[1], 10) || 0)
        id = Math.max(...numbers) + 1

        if (!id || isNaN(id) || !isFinite(id)) {
          id = 1
        }
      }

      costume = { name: `Costume-${id}` }
    }

    const body = JSON.stringify(costume)
    const createResponse = await fetch(`/api/costumes/create`, { ...fetchParams, method: 'POST', body })
    if (!createResponse.ok) {
      app.showSnackbar('Could not create costume, please retry', PanelType.Warning)
      console.error('Error response from server when trying to create costume...')
      return
    }

    const createdCostume = await createResponse.json()

    if (!createdCostume || !createdCostume.success) {
      console.error('Could not create costume')
      app.showSnackbar('Could not create new costume, please retry', PanelType.Warning, 7500)
      return
    }
    await clearCostumes()
    await this.fetch()

    app.showSnackbar('Costume created', PanelType.Info)

    route(`/costumer/${createdCostume.id}`, true)
  }

  duplicateCostume = async (id?: number) => {
    if (!(await this.flush())) return
    const src = id ? this.state.costumes?.find((c) => c.id === id) : this.costume
    const costume = { ...src }
    if (costume.name) {
      costume.name = costume.name.replace(/ copy/i, '') + ' copy'
    }

    const body = JSON.stringify(costume)

    this.setState({ loading: true })
    const createResponse = await fetch(`/api/costumes/create`, { ...fetchParams, method: 'POST', body })

    if (!createResponse.ok) {
      console.error('Error response from server when trying to duplicate costume...')
      app.showSnackbar('Could not duplicate costume, please retry', PanelType.Warning)
      return
    }

    const createdCostume = await createResponse.json()

    if (!createdCostume || !createdCostume.success) {
      console.error('Could not create costume')
      app.showSnackbar('Could not duplicate costume, please retry', PanelType.Warning)
      return
    }

    await clearCostumes()
    await this.fetch()

    app.showSnackbar('Duplicated costume', PanelType.Success)

    route(`/costumer/${createdCostume.id}`, true)
  }

  private replaceCostume(costume: Costume) {
    this.setState({ costumes: this.state.costumes?.map((c) => (c.id === costume.id ? costume : c)) })
  }

  private editCostume(costume: Costume) {
    this.replaceCostume(costume)
    this.dirty.set(costume.id, costume)
    this.throttledUpdate()
  }

  // Serialize snapshots so an older PUT cannot bring back a removed item.
  private flush = () => {
    this.throttledUpdate.cancel()
    this.saving = this.saving.then(async () => {
      for (const [id, costume] of this.dirty) {
        try {
          await saveCostume(costume)
          if (this.dirty.get(id) === costume) this.dirty.delete(id)
        } catch {
          app.showSnackbar('Could not save costume. Try again.', PanelType.Warning)
        }
      }
      return !this.dirty.size
    })
    return this.saving
  }

  downloadCostume = (id?: number) => {
    const costume = id ? (this.state.costumes?.find((c) => c.id === id) ?? null) : this.costume

    if (!costume) {
      return
    }

    const text = JSON.stringify(costume, null, 2)

    const a: HTMLAnchorElement = document.createElement('a')
    a.style.display = 'hidden'
    a.href = window.URL.createObjectURL(new Blob([text], { type: ContentType }))
    a.download = (costume.name ?? costume.id) + '.json'
    a.click()
    a.remove()
  }

  onWheel = (ev: WheelEvent) => {
    ev.preventDefault()
  }

  onCtxMenu = (id: number) => (e: MouseEvent) => {
    e.preventDefault()
    this.setState({ ctxMenu: { id, x: e.clientX, y: e.clientY } })
  }

  closeCtxMenu = () => this.setState({ ctxMenu: null })

  rename = async (id: number) => {
    this.closeCtxMenu()
    const c = this.state.costumes?.find((x) => x.id === id)
    if (!c) return
    const name = prompt('Rename costume', c.name ?? '')
    if (!name || name === c.name) return
    this.editCostume({ ...c, name })
    await this.flush()
  }

  removeAttachment = async (attachmentIdx: number) => {
    if (!this.costume) {
      app.showSnackbar("Can't remove attached wearable when no costume is selected", PanelType.Warning, 5000)
      return
    }
    const attachments = this.costume?.attachments?.slice() as Attachment[]
    attachments.splice(attachmentIdx, 1)

    const costume = { ...this.costume, attachments: attachments as any }

    this.editCostume(costume)
    this.setState({ attachmentIdx: null })
    if (await this.flush()) app.showSnackbar('Removed attachment', PanelType.Success)
  }

  private throttledUpdate = debounce(this.flush, 1000)

  updateAttachment = async (idx: number, attachment: Attachment) => {
    if (!this.costume) {
      app.showSnackbar("Can't update an attached wearable when no costume is selected", PanelType.Warning, 5000)
      return
    }
    const attachments = [...(this.costume.attachments || [])] as Attachment[]
    attachments[idx] = attachment

    const costume = { ...this.costume, attachments: attachments as any }

    this.editCostume(costume)
  }

  private get attachment(): Attachment | null {
    if (this.state.attachmentIdx === null) return null
    return this.costume?.attachments?.[this.state.attachmentIdx] ?? null
  }

  private get bonespheres() {
    return this.scene?.getMeshesById('bonesphere') ?? null
  }

  private get costumeId() {
    if (!this.props.costumeId) {
      return null
    }
    return parseInt(this.props.costumeId, 10)
  }

  private get costume(): Costume | null {
    if (!this.state.costumes || !this.props.costumeId) {
      return null
    }

    return this.state.costumes.find((c) => this.costumeId == c.id) ?? null
  }

  async fetch(): Promise<number | undefined> {
    if (!app.state.wallet) {
      throw new Error('No wallet')
    }

    this.setState({ loading: true })
    let avatarCostumeId: number | undefined

    const wallet = app.state.wallet.toLowerCase()
    try {
      const avatarRes = await cachedFetch(`/api/avatars/${wallet}.json`, { cache: 'reload' })
      const r = await avatarRes.json()
      if (r.success) {
        avatarCostumeId = r.avatar?.src ? undefined : r.avatar?.costume_id
        this.setState({ avatarCostumeId })
      }
    } catch {
      app.showSnackbar('Failed to load avatar costume', PanelType.Warning)
    }

    // Wait for this... (must match CostumesController GET /api/avatars/:wallet/costumes)
    const f = await cachedFetch(`/api/avatars/${wallet}/costumes`)
    const { costumes, success } = (await f.json()) as { costumes: Costume[]; success: boolean }

    if (!success) {
      app.showSnackbar('Failed to load costumes. Please try again', PanelType.Warning)
      this.setState({ loading: false })
      throw new Error('Could not fetch costumes')
    }
    this.setState({ costumes: costumes.map((c) => ({ ...c, attachments: costumeParts(c.attachments) })), loading: false })

    return avatarCostumeId
  }

  hideBoneSpheres() {
    this.resetBoneSphereHighlights(null)
  }

  private getWearablesForRender() {
    return (
      this.costume?.attachments?.slice(0, costumeLimit).map((attachment, idx) => {
        if (!attachment.wid) return null
        const length = this.costume?.attachments?.length ?? 0
        const key = [idx, attachment.bone, attachment.wid, length].join('-')

        return <Wearable key={key} scene={this.scene} attachment={attachment} selected={idx === this.state.attachmentIdx} gizmoManager={this.gizmoManager} onSelect={() => this.setState({ attachmentIdx: idx })} />
      }) ?? null
    )
  }

  render() {
    if (!app.signedIn) {
      if (app.state.loading) return null
      return <Redirect to="/account" />
    }

    const avatar = this.scene && (
      <Avatar scene={this.scene} costume={this.costume}>
        {this.getWearablesForRender()}
      </Avatar>
    )

    const worn = !this.props.costumeId ? false : this.state.avatarCostumeId == parseInt(this.props.costumeId, 10)
    const editorKey = `editor-${this.state.attachmentIdx}-${this.props.costumeId}`
    const attachments = this.costume?.attachments ?? []
    const opposite = this.opposite
    const { ctxMenu } = this.state
    const costumes = sortBy(this.state.costumes, (c) => c.name)

    return (
      <section class={`columns nav costumer-page${this.state.navOpen ? '' : ' nav-collapsed'}`}>
        <nav class="costume-list">
          <div>
            <button type="button" class="secondary" onClick={pending(this.createCostume)}>
              New
            </button>
            <button type="button" disabled={!this.costume || worn || this.state.unowned.length > 0} onClick={pending(this.setActive)}>
              {worn ? 'Wearing' : 'Wear'}
            </button>
            <button type="button" aria-expanded={this.state.navOpen} onClick={() => this.setState({ navOpen: !this.state.navOpen })}>
              {this.state.navOpen ? 'Hide list' : 'Show list'}
            </button>
          </div>
          <ul>
            {costumes.map((c) => (
              <li key={c.id} class={this.costumeId === c.id ? 'active' : ''} aria-selected={this.costumeId === c.id} onContextMenu={this.onCtxMenu(c.id)}>
                <a
                  href={`/costumer/${c.id}`}
                  onClick={(e) => {
                    e.preventDefault()
                    route(`/costumer/${c.id}`, true)
                  }}
                >
                  {c.name || `costume#${c.id}`}
                  {this.state.avatarCostumeId === c.id && <small>wearing</small>}
                </a>
              </li>
            ))}
          </ul>
          {ctxMenu && (
            <div onClick={this.closeCtxMenu} style="position:fixed;inset:0;z-index:99">
              <menu
                class="context interact-popout"
                style={{ width: 'max-content', bottom: 'auto' }}
                ref={(menu) => {
                  if (!menu) return
                  const box = menu.parentElement!.getBoundingClientRect()
                  menu.style.left = Math.max(0, Math.min(ctxMenu.x - box.left, box.width - menu.offsetWidth)) + 'px'
                  menu.style.top = Math.max(0, Math.min(ctxMenu.y - box.top, box.height - menu.offsetHeight)) + 'px'
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <li onClick={() => this.rename(ctxMenu.id)}>Rename</li>
                <li
                  onClick={() => {
                    this.closeCtxMenu()
                    void this.duplicateCostume(ctxMenu.id)
                  }}
                >
                  Duplicate
                </li>
                <li
                  onClick={() => {
                    this.closeCtxMenu()
                    void this.deleteCostume(ctxMenu.id)
                  }}
                >
                  Delete
                </li>
                <li
                  onClick={() => {
                    this.closeCtxMenu()
                    this.downloadCostume(ctxMenu.id)
                  }}
                >
                  Download JSON
                </li>
                <li
                  onClick={() => {
                    this.closeCtxMenu()
                    void downloadVrm(costumes.find((c) => c.id === ctxMenu.id))
                  }}
                >
                  Download VRM
                </li>
              </menu>
            </div>
          )}
        </nav>

        <article>
          <h1>
            {this.costume?.name}{' '}
            {this.costume && (
              <button type="button" onClick={() => this.rename(this.costume!.id)}>
                Rename
              </button>
            )}
          </h1>

          <figure>
            <div id="gizmos" class={this.state.attachmentIdx !== null ? 'active' : 'inactive'}>
              <button class="iconish" disabled={this.state.attachmentIdx === null} id="gizmo-position">
                P
              </button>
              <button class="iconish" disabled={this.state.attachmentIdx === null} id="gizmo-rotation">
                R
              </button>
              <button class="iconish" disabled={this.state.attachmentIdx === null} id="gizmo-scale">
                S
              </button>
            </div>

            <canvas onWheel={this.onWheel} onMouseMove={this.onCanvasPointerMove} onMouseLeave={this.onCanvasLeave} class="costumer" ref={this.mountCanvas} />
          </figure>
          {avatar}
        </article>

        <aside>
          <div class="add-wearable">
            <select
              aria-label="Add wearable to"
              disabled={!this.costume || attachments.length >= costumeLimit}
              onChange={(e) => {
                const bone = e.currentTarget.value
                e.currentTarget.value = ''
                if (bone) this.addAttachmentForBone(bone)
              }}
            >
              <option value="">{attachments.length >= costumeLimit ? 'All slots used' : '+ Add wearable to...'}</option>
              {BoneNames.filter((b) => !b.includes('index')).map((b) => (
                <option key={b} value={b}>
                  {part(b)}
                </option>
              ))}
            </select>{' '}
            <small>
              {attachments.length}/{costumeLimit} slots
            </small>{' '}
            <a href="/wearables/new">Create wearable</a>
          </div>

          {this.state.unowned.length > 0 && (
            <p class="shopping-list">
              you must buy these wearables to wear this:
              {this.state.unowned.map((wid) => (
                <span key={wid}>{wid}</span>
              ))}
            </p>
          )}

          <div class="wearables">
            {attachments.map((a, idx) => {
              const selected = idx == this.state.attachmentIdx
              return (
                <button type="button" key={`${a.wid}-${idx}`} class="attachment" aria-pressed={selected} onClick={() => this.setState({ attachmentIdx: idx })}>
                  {a.wid ? <WearableIcon id={a.wid} title={a.wearable?.name ?? a.wid} /> : null}
                  <cite class="bone">{part(a.bone)}</cite>
                </button>
              )
            })}
          </div>
          {this.state.attachmentIdx !== null && attachments[this.state.attachmentIdx]
            ? [
                opposite && (
                  <button type="button" disabled={attachments.length >= costumeLimit} onClick={this.mirror}>
                    Mirror to {part(opposite).toLowerCase()}
                  </button>
                ),
                <Editor
                  ref={this.editor}
                  key={editorKey}
                  attachmentIdx={this.state.attachmentIdx}
                  costume={this.costume}
                  deleteAttachment={this.removeAttachment}
                  updateAttachment={(a) => this.updateAttachment(this.state.attachmentIdx!, a)}
                />,
                <WearableSelector attachment={attachments[this.state.attachmentIdx]} bone={attachments[this.state.attachmentIdx].bone} onPick={(a) => this.updateAttachment(this.state.attachmentIdx!, a)} />,
              ]
            : null}
          {this.costume && attachments.length > 1 && (
            <button
              type="button"
              onClick={pending(async () => {
                const id = this.costume?.id
                if (id && (await this.flush())) route('/shop/sell/' + id)
              })}
            >
              Sell this look
            </button>
          )}
          <button type="button" disabled={!this.costume} onClick={pending(() => downloadVrm(this.costume))}>
            Download VRM
          </button>
        </aside>
      </section>
    )
  }
}
