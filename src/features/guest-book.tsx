import Config from '../../common/config'
import { guestMessage, signed } from '../../common/helpers/guest-book'
import { GuestBookRecord } from '../../common/messages/feature'
import { voxImporter } from '../../common/vox-import/vox-import'
import { signMessage } from '../../web/src/auth/login-helper'
import { Position, Rotation, Scale, EditorProps } from '../../web/src/components/editor'
import Panel, { PanelType } from '../../web/src/components/panel'
import { app } from '../../web/src/state'
import { Advanced, FeatureEditor, FeatureEditorProps, Toolbar } from '../ui/features'
import { toggleGuestBookUi } from '../ui/guest-book-ui'
import ActionGui from '../ui/gui/action-button-gui'
import { FeatureMetadata, FeatureTemplate } from './_metadata'
import { Feature3D } from './feature'

interface GuestBookSharedState {
  signatures: { [wallet: string]: string }
  revision?: number
}

export default class GuestBook extends Feature3D<GuestBookRecord> {
  static signGuestbookSound: BABYLON.Sound | null = null
  static metadata: FeatureMetadata = {
    title: 'Guest Book',
    subtitle: 'visitors leave a note',
    type: 'guest-book',
    image: '/icons/guest-book.png',
  }
  static template: FeatureTemplate = {
    type: 'guest-book',
    scale: [1, 1, 1],
    signature_text: 'Welcome!',
  }
  sharedState: GuestBookSharedState = { signatures: {} }
  onSignatures?: () => void
  private pending?: string
  private signing = false
  ActionGui: ActionGui | null = null

  get signChatCommandEnabled() {
    return !!this.description.allowSignChatCommand
  }

  get hasUserSigned() {
    const wallet = app.state.wallet
    if (!wallet) {
      return false
    }
    return this.verifySignature(wallet, this.signatures[wallet])
  }

  get signatures() {
    return this.sharedState?.signatures || {}
  }

  get canReset() {
    return this.parcel.socketAuth === 'Owner' || this.parcel.socketAuth === 'Collaborator'
  }

  get signatureMessage() {
    return guestMessage(this.parcel.id, this.description.signature_text)
  }

  whatIsThis() {
    return <label>This feature allows visitors to sign and record their visit.</label>
  }

  shouldBeInteractive() {
    return !this.hasUserSigned || this.parcel.canEdit
  }

  getVerifiedWallets(): Array<string> {
    return Object.keys(this.signatures).filter((wallet) => {
      return this.verifySignature(wallet, this.signatures[wallet])
    })
  }

  clearSignatures() {
    if (this.canReset) this.submit({ reset: true })
  }

  verifySignature(wallet: string, signature: string | undefined) {
    return signed(this.signatureMessage, wallet, signature)
  }

  receiveState(state: GuestBookSharedState) {
    if (this.sharedState.revision && (state?.revision ?? 0) <= this.sharedState.revision) return
    this.sharedState = state || { signatures: {} }
    this.onSignatures?.()
    if (!this.pending || this.signatures[app.state.wallet || ''] !== this.pending) return
    this.pending = undefined
    this.hideGui()
    app.showSnackbar('Guestbook signed.', PanelType.Success)
    this.avatar?.emote('\u{1F31F}', this.positionInGrid.subtract(new BABYLON.Vector3(0, 1, 0)))
    if (GuestBook.signGuestbookSound) {
      GuestBook.signGuestbookSound.setPosition(this.absolutePosition)
      GuestBook.signGuestbookSound.play()
    }
  }

  private submit(change: { signature: string } | { reset: true }) {
    if (typeof this.parcel.id !== 'number' || !this.parcel.grid.isOpen || this.parcel.localOnly || this.disposed) return app.showSnackbar('Guestbook offline. Try again when connected.', PanelType.Warning)
    // Only the server can replace the local book, after the write commits.
    if ('signature' in change) this.pending = change.signature
    this.parcel.grid.patchParcelState(this.parcel.id, { [this.uuid]: change })
  }

  async signGuestBook() {
    const wallet = app.state.wallet
    if (!wallet || !window.ethereum) return app.showSnackbar('Connect your wallet to sign.', PanelType.Warning)
    if (this.signing || this.hasUserSigned) return
    this.signing = true
    try {
      const signature = await signMessage(window.ethereum, wallet, this.signatureMessage)
      if (!signature) return
      if (wallet !== app.state.wallet || !this.verifySignature(wallet, signature)) return app.showSnackbar('Could not verify your signature.', PanelType.Warning)
      this.submit({ signature })
    } catch {
      app.showSnackbar('Could not sign the guestbook.', PanelType.Warning)
    } finally {
      this.signing = false
    }
  }

  async generate() {
    const url = Config.voxModelURL('https://voxels.com/models/guest-book.vox', this.parcel, 'vox-model')
    this.mesh = await voxImporter().import(url, { signal: this.abortController.signal })
    this.mesh.isPickable = true
    this.mesh.id = this.uniqueEntityName('mesh')

    this.setCommon()

    this.addEvents()
    this.addTrigger({ onTrigger: this.onTrigger, onUnTrigger: this.onUnTrigger, proximityToTrigger: 3 })

    if (!GuestBook.signGuestbookSound && this.audio) {
      GuestBook.signGuestbookSound = this.audio.createSound({
        name: 'sign-guestbook-sound',
        url: `/sounds/alerts/sign-guestbook.wav`,
        options: { loop: false, autoplay: false },
      })
    }
  }

  onClick = () => {
    toggleGuestBookUi(this)
  }

  onTrigger = () => {
    if (!app.signedIn) {
      return
    }
    if (this.parcel.canEdit || !this.hasUserSigned) {
      this.showGui()
    }
  }

  onUnTrigger = () => {
    this.hideGui()
  }

  showGui() {
    if (this.ActionGui) return

    this.ActionGui = new ActionGui(this)
    !this.hasUserSigned &&
      this.ActionGui.addButton('Sign Guestbook', {
        onClick: () => this.signGuestBook(),
        height: '50px',
        fontSizePx: '18px',
      })
    this.parcel.canEdit &&
      this.ActionGui.addButton('Manage', {
        positionInGrid: [1, 0],
        onClick: this.onClick,
        height: '50px',
        fontSizePx: '18px',
      })

    this.ActionGui.generate()
  }

  hideGui() {
    if (this.ActionGui) {
      this.ActionGui.dispose()
      this.ActionGui = null
    }
  }

  dispose() {
    if (this.ActionGui) {
      this.ActionGui.dispose()
      this.ActionGui = null
    }
    this._dispose()
  }

  toString() {
    return `[Guest book]`
  }
}

class Editor extends FeatureEditor<GuestBook> {
  constructor(props: FeatureEditorProps<GuestBook>) {
    super(props)

    this.state = {
      id: props.feature.description.id,
      signature_text: props.feature.description.signature_text,
      allowSignChatCommand: !!props.feature.description.allowSignChatCommand,
      error: null,
    }
  }

  componentDidUpdate() {
    this.merge({
      id: this.state.id,
      allowSignChatCommand: !!this.state.allowSignChatCommand,
    })
  }

  updateSignatureMessage() {
    if (!this.state.signature_text || this.state.signature_text.length == 0) {
      this.setState({ error: "Message can't be empty." })
      return
    }
    this.merge({
      signature_text: this.state.signature_text,
      allowSignChatCommand: this.state.allowSignChatCommand,
    })
  }

  render() {
    return (
      <section>
        <Toolbar feature={this.props.feature} scene={this.props.scene} />
        <EditorProps>
          {/* keys are provided so that the getState in the component is reset after gizmo is used */}
          <Position feature={this.props.feature} key={this.props.feature.position.toString()} />
          <Scale feature={this.props.feature} key={this.props.feature.scale.toString()} />
          <Rotation feature={this.props.feature} key={this.props.feature.rotation.toString()} />
          {this.state.error && <Panel type="warning">{this.state.error}</Panel>}
          <div className="f">
            <label>Sign Message</label>
            <textarea style={{ width: '100%', height: '50px' }} onInput={(e) => this.setState({ signature_text: e.currentTarget.value })} value={this.state.signature_text} />
            <p style="color: #CCC;font-size: 85%;">
              This message will appear when a signature is requested. Please be aware that changing this message will <strong>invalidate</strong> any previously recorded signatures.
            </p>
            <button onClick={() => this.updateSignatureMessage()}>Save signature message</button>
          </div>
          <Advanced>
            <div className="f">
              <label>Feature ID</label>
              <input value={this.state.id} onInput={(e) => this.setState({ id: e.currentTarget.value })} type="text" />
            </div>

            <label>
              <input type="checkbox" checked={!!this.state.allowSignChatCommand} onChange={(e) => this.setState({ allowSignChatCommand: e.currentTarget.checked })} />
              Users can sign using the '/sign' chat command
            </label>
          </Advanced>
        </EditorProps>
      </section>
    )
  }
}

GuestBook.Editor = Editor
