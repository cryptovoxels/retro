import { Component } from 'preact'
import { uploadWithProgress } from '../../common/helpers/upload-media'
import { clearCostumes } from '../../web/src/costumer/utils'
import { app } from '../../web/src/state'
import { Animations } from '../avatar-animations'
import Orbit from '../controls/orbit'

type State = {
  busy: boolean
  progress: number
  errors: string[]
  walking: boolean
  status: string
}

function localAvatar() {
  return window.connector?.persona?.avatar
}

export class AvatarTab extends Component<{}, State> {
  state: State = {
    busy: false,
    progress: 0,
    errors: [],
    walking: false,
    status: '',
  }

  private closed = false
  private preview?: {
    avatar: NonNullable<ReturnType<typeof localAvatar>>
    file: File
    url: string
    animation: Animations | null
    orbit?: Orbit
    changes?: string
  }

  componentWillUnmount() {
    this.closed = true
    this.endPreview()
  }

  private endPreview(src?: string) {
    if (!this.preview) return
    const { avatar, animation, orbit, url } = this.preview
    this.preview = undefined
    avatar.animationOverride = animation
    orbit?.dispose()
    if (avatar.src === url) avatar.clearPreview(src)
    URL.revokeObjectURL(url)
  }

  onFile = async (e: Event) => {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file || this.state.busy) return

    this.endPreview()
    this.setState({ busy: true, progress: 0, errors: [], walking: false, status: 'compiling...' })
    try {
      const { compileVrm } = await import('../vrm')
      const { bytes, errors, changes } = await compileVrm(file)
      if (this.closed) return
      if (errors.length || !bytes) {
        this.setState({ busy: false, errors, status: '' })
        return
      }
      const avatar = localAvatar()
      const controls = window.connector?.controls
      if (!avatar || !controls) throw new Error('enter Voxels to preview your avatar')
      const compiled = new File([bytes as BlobPart], file.name.replace(/\.vrm$/i, '') + '.vrm', { type: 'application/octet-stream' })
      const url = URL.createObjectURL(compiled)
      this.preview = { avatar, file: compiled, url, animation: avatar.animationOverride, changes }
      const loaded = await avatar.wearPreview(url)
      if (this.closed) return
      if (!loaded || avatar !== localAvatar()) throw new Error('could not preview this avatar')
      this.preview.orbit = new Orbit(controls, () => false)
      controls.targetCameraDistance = 3
      controls.camera.orbitHeight = -0.62
      controls.camera.rotation.set(0.1, controls.persona.rotation.y + Math.PI, 0)
      avatar.animationOverride = Animations.Idle
      this.setState({ busy: false, status: 'drag to turn, scroll to zoom' })
    } catch (e) {
      this.endPreview()
      if (!this.closed) this.setState({ busy: false, errors: [e instanceof Error ? e.message : 'preview failed'], status: '' })
    }
  }

  save = async () => {
    const preview = this.preview
    const avatar = localAvatar()
    if (!avatar || this.state.busy) return
    this.setState({ busy: true, progress: 0, errors: [], status: preview ? 'uploading...' : 'removing...' })
    try {
      let src = null
      if (preview) {
        const result = await uploadWithProgress(preview.file, (progress) => this.setState({ progress }), 'avatar')
        if (this.closed) return
        if (!result.success) throw new Error(result.error || 'upload failed')
        src = result.location
        this.setState({ status: 'saving...' })
      }
      const res = await fetch('/api/avatar/appearance', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ src }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'save failed')
      }
      await clearCostumes()
      if (this.preview && src) this.endPreview(src)
      else avatar.clearPreview(src)
      if (!this.closed) this.setState({ busy: false, status: src ? 'saved' : 'back to your Voxels avatar' })
    } catch (e) {
      if (!this.closed) this.setState({ busy: false, errors: [e instanceof Error ? e.message : 'save failed'], status: '' })
    }
  }

  walk = () => {
    if (!this.preview) return
    const walking = !this.state.walking
    this.preview.avatar.animationOverride = walking ? Animations.Walk : Animations.Idle
    this.setState({ walking })
  }

  cancelPreview = () => {
    this.endPreview()
    this.setState({ status: '', errors: [] })
  }

  render() {
    const { busy, progress, errors, walking, status } = this.state
    const wearing = localAvatar()?.src
    const costume = app.state.costume

    return (
      <section>
        <h1>Avatar</h1>
        <p>Preview a VRM 0.x avatar here. It only uploads when you save.</p>

        <div class="f">
          <label htmlFor="avatar-file">vrm file</label>
          <input id="avatar-file" type="file" accept=".vrm" disabled={busy} onChange={this.onFile} />
        </div>

        {busy && progress > 0 && progress < 100 && (
          <div class="f">
            <label>upload</label>
            <span>{Math.round(progress)}%</span>
          </div>
        )}

        {status && (
          <div class="f">
            <label>status</label>
            <span>{status}</span>
          </div>
        )}

        {errors.length > 0 && (
          <div class="f">
            <label>failed</label>
            <ul>
              {errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          </div>
        )}

        {this.preview?.changes && <p>{this.preview.changes}</p>}
        {this.preview && (
          <div class="f">
            <label />
            <button type="button" disabled={busy} onClick={this.walk}>
              {walking ? 'stand' : 'walk'}
            </button>
            <button type="button" disabled={busy} onClick={this.save}>
              save
            </button>
            <button type="button" disabled={busy} onClick={this.cancelPreview}>
              cancel
            </button>
          </div>
        )}

        {wearing && !this.preview && !busy && (
          <div class="f">
            <label />
            <button type="button" onClick={this.save}>
              {costume?.id ? 'wear ' + (costume.name || 'my saved costume') : 'remove avatar'}
            </button>
          </div>
        )}
      </section>
    )
  }
}
