import { Component, JSX } from 'preact'
import { isMobile } from '../../common/helpers/detector'
import { AudioSettings } from '../audio/audio-engine'
import { setRadioVolume } from '../../web/src/radio/global'
import Connector from '../connector'
import { FOV } from '../graphic/field-of-view'
import { type GraphicEngine, GraphicLevels, GraphicSettings } from '../graphic/graphic-engine'
import type { MinimapSettings } from '../minimap'
import { chatSettings } from './interact/chat'
import { ghostSettings } from '../ghosts'
import { voiceSettings } from '../voice-settings'
import { DEFAULT_SENSITIVITY, MAX_SENSITIVITY, MIN_SENSITIVITY } from '../controls/user-control-settings'
import { getTheme, setTheme } from '../../common/helpers/theme'
import { shadowEnabled, shadowGamma, shadowIntensity, shadowSize } from '../graphic/avatar-occlusion'

function toReversedPercentage(value: number, min: number, max: number): number {
  return ((max - value) / (max - min)) * 100
}

function fromReversedPercentage(percentage: number, min: number, max: number): number {
  return max - (percentage / 100) * (max - min)
}

type PersistedAudio = AudioSettings & { musicVolume: number }
type AudioChannel = keyof PersistedAudio

function loadPersistedAudio(): PersistedAudio | undefined {
  let musicVolume = 1
  try {
    const stored = localStorage.getItem('audioSettings')
    if (stored) {
      const s = JSON.parse(stored)
      if (typeof s.musicVolume === 'number') musicVolume = s.musicVolume
    }
  } catch {}
  const engine = window._audio?.getSettings()
  if (engine) return { ...engine, musicVolume }
  return { parcelAudioVolume: 1, soundEffectsVolume: 1, musicVolume }
}

type Props = {
  scene: BABYLON.Scene
  minimapSettings: MinimapSettings
}

type InputDevice = { label: string; deviceId: string }

interface State {
  audio: PersistedAudio | undefined
  graphic: GraphicSettings
  fov: number
  minimap: MinimapSettings
  showMinimapSettings: boolean
  mouseSensitivityPercentage: number
  voiceEnabled: boolean
  voiceDeviceId: string
  voicePitch: number
  voiceMonitor: boolean
  voiceInputDevices: InputDevice[]
  darkMode: boolean
}

export class SettingsUI extends Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = {
      audio: loadPersistedAudio(),
      graphic: this.graphicsEngine.getSettings(),
      fov: this.fov.value,
      minimap: this.minimap,
      showMinimapSettings: !isMobile(),
      // we reverse the value as higher values are lower sensitivities
      mouseSensitivityPercentage: toReversedPercentage(this.cameraSettings.angularSensitivity, MIN_SENSITIVITY, MAX_SENSITIVITY),
      voiceEnabled: voiceSettings.enabled,
      voiceDeviceId: voiceSettings.deviceId,
      voicePitch: voiceSettings.pitch,
      voiceMonitor: voiceSettings.monitor,
      voiceInputDevices: [{ label: 'Default', deviceId: 'default' }],
      darkMode: getTheme() === 'dark',
    }

    this.fov.addEventListener(
      'changed',
      () => {
        if (this.fov.value !== this.state.fov) {
          this.setState({ fov: this.fov.value })
        }
      },
      { passive: true },
    )

    this.cameraSettings.addEventListener(
      'sensitivity-changed',
      () => {
        const mouseSensitivityPercentage = toReversedPercentage(this.cameraSettings.angularSensitivity, MIN_SENSITIVITY, MAX_SENSITIVITY)
        if (mouseSensitivityPercentage !== this.state.mouseSensitivityPercentage) {
          this.setState({ mouseSensitivityPercentage: mouseSensitivityPercentage })
        }
      },
      { passive: true },
    )
  }

  componentDidMount() {
    if (typeof this.state.audio?.musicVolume === 'number') {
      setRadioVolume(this.state.audio.musicVolume)
    }
    this.refreshVoiceDevices()
    navigator.mediaDevices?.addEventListener('devicechange', this.refreshVoiceDevices)
    voiceSettings.addEventListener('changed', this.onVoiceSettingsChange)
  }

  componentWillUnmount() {
    navigator.mediaDevices?.removeEventListener('devicechange', this.refreshVoiceDevices)
    voiceSettings.removeEventListener('changed', this.onVoiceSettingsChange)
  }

  refreshVoiceDevices = () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    navigator.mediaDevices.enumerateDevices().then((devices) => {
      const inputs = devices.filter((d) => d.kind === 'audioinput')
      if (!inputs.length || !inputs.some((d) => d.label)) {
        this.setState({ voiceInputDevices: [{ label: 'Default', deviceId: 'default' }] })
        return
      }
      this.setState({
        voiceInputDevices: [{ label: 'Default', deviceId: 'default' }, ...inputs.map((d) => ({ label: d.label || 'Microphone', deviceId: d.deviceId }))],
      })
    })
  }

  onVoiceSettingsChange = () => {
    this.setState({
      voiceEnabled: voiceSettings.enabled,
      voiceDeviceId: voiceSettings.deviceId,
      voicePitch: voiceSettings.pitch,
      voiceMonitor: voiceSettings.monitor,
    })
  }

  onToggleVoice(inputElement: HTMLInputElement) {
    voiceSettings.enabled = inputElement.checked
    this.forceUpdate()
  }

  onVoiceDeviceChange(e: InputEvent) {
    const el = e.currentTarget as HTMLSelectElement
    voiceSettings.deviceId = el.value
    this.forceUpdate()
  }

  onVoicePitchChange(e: InputEvent) {
    const el = e.currentTarget as HTMLInputElement
    voiceSettings.pitch = parseFloat(el.value)
    this.forceUpdate()
  }

  onToggleVoiceMonitor(inputElement: HTMLInputElement) {
    voiceSettings.monitor = inputElement.checked
    this.forceUpdate()
  }

  get audioEngine() {
    return window._audio
  }

  get graphicsEngine(): GraphicEngine {
    return window.graphic
  }

  get fov(): FOV {
    return window.fov
  }

  get cameraSettings() {
    return window.cameraSettings
  }

  get minimap(): MinimapSettings {
    return this.props.minimapSettings
  }

  get connector() {
    return window.connector as Connector
  }

  setStateAsync(state: any): Promise<void> {
    return new Promise((resolve) => {
      this.setState(state, resolve)
    })
  }

  async onVolumeChange(channel: AudioChannel, value: number) {
    if (!this.state.audio) return

    const audio = this.state.audio
    audio[channel] = value
    await this.setStateAsync({ audio })
    this.sendAudioSettings()
  }

  sendAudioSettings() {
    if (!this.state.audio) return
    const { musicVolume, ...engineSettings } = this.state.audio
    setRadioVolume(musicVolume)
    window.localStorage.setItem('audioSettings', JSON.stringify(this.state.audio))
    this.audioEngine?.setSettings(engineSettings)
  }

  onGraphicLevelChange(e: InputEvent) {
    const srcElement = e.currentTarget as HTMLInputElement
    const g = this.state.graphic
    g.level = parseInt(srcElement.value, 10) || 0
    this.setState({ graphic: g })
    this.sendGraphicsSettings()
  }

  onFOVChange(e: InputEvent) {
    const srcElement = e.currentTarget as HTMLInputElement
    const deg = parseFloat(srcElement.value)
    const fov = (deg * Math.PI) / 180
    this.setState({ fov })
    this.fov.value = fov
  }

  onSensitivityChange(e: InputEvent) {
    const srcElement = e.currentTarget as HTMLInputElement
    const sensitivityPercentage = parseFloat(srcElement.value)
    console.debug('onSensitivityChange', sensitivityPercentage)
    const angularSensitivity = fromReversedPercentage(sensitivityPercentage, MIN_SENSITIVITY, MAX_SENSITIVITY)
    this.cameraSettings.angularSensitivity = angularSensitivity
  }

  onSpeed(percent: number) {
    this.connector.controls.setSpeed(percent)
    this.forceUpdate()
  }

  onToggleMinimap(inputElement: HTMLInputElement) {
    const minimap = this.state.minimap
    minimap.enabled = inputElement.checked
    this.setStateAsync({ minimap })
  }

  onToggleMinimapZoom(inputElement: HTMLInputElement) {
    const minimap = this.state.minimap
    minimap.zoomed = inputElement.checked
    this.setStateAsync({ minimap })
  }

  onToggleMinimapRotate(inputElement: HTMLInputElement) {
    const minimap = this.state.minimap
    minimap.rotate = inputElement.checked
    this.setStateAsync({ minimap })
  }

  onToggleChat(inputElement: HTMLInputElement) {
    chatSettings.enabled = inputElement.checked
    this.forceUpdate()
  }

  onToggleDark(inputElement: HTMLInputElement) {
    setTheme(inputElement.checked ? 'dark' : 'light')
    this.setState({ darkMode: inputElement.checked })
  }

  sendGraphicsSettings() {
    this.graphicsEngine.setSettings(this.state.graphic)
  }

  changeRendering(key: 'reflections' | 'opacitySorting', enabled: boolean) {
    this.graphicsEngine.setSettings({ ...this.state.graphic, [key]: enabled })
    location.reload()
  }

  render() {
    const controls = this.connector?.controls
    return (
      <section class="settings">
        <h1>Settings</h1>

        <section>
          <h3>graphics</h3>
          <dl class="props">
            <dt>
              <label for="reflections">Reflections</label>
            </dt>
            <dd>
              <input id="reflections" type="checkbox" checked={!!this.state.graphic.reflections} onChange={(e) => this.changeRendering('reflections', e.currentTarget.checked)} />
            </dd>
            <dt>
              <label for="opacity-sorting">Opacity Sorting</label>
            </dt>
            <dd>
              <input id="opacity-sorting" type="checkbox" checked={!!this.state.graphic.opacitySorting} onChange={(e) => this.changeRendering('opacitySorting', e.currentTarget.checked)} />
            </dd>
            {window.graphic?.postProcesses?.avatarShadow && (
              <>
                <dt>
                  <label for="avatar-shadows">Avatar shadows</label>
                </dt>
                <dd>
                  <input id="avatar-shadows" type="checkbox" checked={shadowEnabled.value} onChange={(e) => (shadowEnabled.value = e.currentTarget.checked)} />
                </dd>
              </>
            )}
            {!isMobile() && (
              <>
                <dt>Quality</dt>
                <dd>
                  <select value={this.state.graphic.level} onChange={this.onGraphicLevelChange.bind(this) as any}>
                    <option value={GraphicLevels.Low}>Low</option>
                    <option value={GraphicLevels.Medium}>Medium</option>
                    <option value={GraphicLevels.High}>High</option>
                    <option value={GraphicLevels.Ultra}>Ultra</option>
                  </select>
                </dd>
              </>
            )}
          </dl>
          <p>Changing reflections or opacity sorting reloads the world.</p>
          {window.graphic?.postProcesses?.avatarShadow && (
            <details>
              <summary>shadow tuning</summary>
              <dl class="props">
                <dt>Intensity</dt>
                <dd>
                  <input type="range" min={0} max={1} step={0.05} value={shadowIntensity.value} onInput={(e) => (shadowIntensity.value = +e.currentTarget.value)} />
                </dd>
                <dt>Gamma</dt>
                <dd>
                  <input type="range" min={0.1} max={10} step={0.05} value={shadowGamma.value} onInput={(e) => (shadowGamma.value = +e.currentTarget.value)} />
                </dd>
                <dt>Size</dt>
                <dd>
                  <input type="range" min={0.1} max={2} step={0.05} value={shadowSize.value} onInput={(e) => (shadowSize.value = +e.currentTarget.value)} />
                </dd>
              </dl>
            </details>
          )}
        </section>

        <section>
          <h3>general</h3>
          <dl class="props">
            <dt>Field of view</dt>
            <dd>
              <input type="range" min={30} max={100} step={1} value={Math.round((this.state.fov * 180) / Math.PI)} onInput={this.onFOVChange.bind(this) as any} />
            </dd>

            {!isMobile() && (
              <>
                <dt>Mouse sensitivity</dt>
                <dd>
                  <input list="sensitivity-markers" type="range" step={1} max={100} min={1} value={this.state.mouseSensitivityPercentage} onInput={this.onSensitivityChange.bind(this) as any} />
                  <datalist id="sensitivity-markers">
                    <option value={Math.round(toReversedPercentage(DEFAULT_SENSITIVITY, MIN_SENSITIVITY, MAX_SENSITIVITY))}>default</option>
                  </datalist>
                </dd>
              </>
            )}

            {controls && (
              <>
                <dt>
                  <label for="walk-speed">Walk and fly speed</label>
                </dt>
                <dd>
                  <input id="walk-speed" type="range" min={5} max={100} step={5} value={controls.walkPercent} onInput={(e) => this.onSpeed(e.currentTarget.valueAsNumber)} />
                  <output for="walk-speed">{controls.walkPercent}%</output>
                </dd>
              </>
            )}

            {this.state.showMinimapSettings && (
              <>
                <dt>Mini map</dt>
                <dd>
                  <input type="checkbox" onChange={(e) => this.onToggleMinimap(e.target as HTMLInputElement)} checked={!!this.state.minimap?.enabled} />
                </dd>
              </>
            )}
            {this.state.showMinimapSettings && !!this.state.minimap?.enabled && (
              <>
                <dt>Zoom out mini map</dt>
                <dd>
                  <input type="checkbox" onChange={(e) => this.onToggleMinimapZoom(e.target as HTMLInputElement)} checked={!!this.state.minimap?.zoomed} />
                </dd>
              </>
            )}
            {this.state.showMinimapSettings && !!this.state.minimap?.enabled && (
              <>
                <dt>Rotate mini map</dt>
                <dd>
                  <input type="checkbox" onChange={(e) => this.onToggleMinimapRotate(e.target as HTMLInputElement)} checked={!!this.state.minimap?.rotate} />
                </dd>
              </>
            )}

            {toggleLabel('show-chat', 'Show chat')}
            <dd>
              <input id="show-chat" type="checkbox" onChange={(e) => this.onToggleChat(e.target as HTMLInputElement)} checked={chatSettings.enabled} />
            </dd>

            {toggleLabel('show-ghosts', 'Show ghosts')}
            <dd>
              <input
                id="show-ghosts"
                type="checkbox"
                onChange={(e) => {
                  ghostSettings.enabled = (e.target as HTMLInputElement).checked
                  this.forceUpdate()
                }}
                checked={ghostSettings.enabled}
              />
            </dd>

            {toggleLabel('dark-mode', 'Dark mode')}
            <dd>
              <input id="dark-mode" type="checkbox" onChange={(e) => this.onToggleDark(e.target as HTMLInputElement)} checked={this.state.darkMode} />
            </dd>
          </dl>
        </section>

        <section>
          <h3>audio</h3>
          <dl class="props">
            <VolumeControl settingsUI={this} channel="parcelAudioVolume" label="Parcel audio" />
            <VolumeControl settingsUI={this} channel="soundEffectsVolume" label="Sound effects" />
            <VolumeControl settingsUI={this} channel="musicVolume" label="Voxel radio" />
          </dl>
        </section>

        <section>
          <h3>voice chat</h3>
          <dl class="props">
            <dt>Voice chat</dt>
            <dd>
              <label>
                <input type="checkbox" onChange={(e) => this.onToggleVoice(e.target as HTMLInputElement)} checked={this.state.voiceEnabled} />
                {this.state.voiceEnabled ? 'On' : 'Off'}
              </label>
            </dd>

            {this.state.voiceEnabled && (
              <>
                <dt>Microphone</dt>
                <dd>
                  <select value={this.state.voiceDeviceId} onChange={this.onVoiceDeviceChange.bind(this) as any}>
                    {this.state.voiceInputDevices.map((d) => (
                      <option value={d.deviceId}>{d.label}</option>
                    ))}
                  </select>
                </dd>

                <dt>Pitch</dt>
                <dd>
                  <input type="range" min={-12} max={12} step={1} value={this.state.voicePitch} onInput={this.onVoicePitchChange.bind(this) as any} />
                </dd>
                <dt>Monitor yourself</dt>
                <dd>
                  <input type="checkbox" onChange={(e) => this.onToggleVoiceMonitor(e.target as HTMLInputElement)} checked={this.state.voiceMonitor} />
                </dd>
              </>
            )}
          </dl>
        </section>
      </section>
    )
  }
}

function toggleLabel(id: string, name: string) {
  return <dt>{isMobile() ? <label for={id}>{name}</label> : name}</dt>
}

function VolumeControl({ channel, settingsUI, label, minVolume, maxVolume }: { channel: AudioChannel; settingsUI: SettingsUI; label: string; minVolume?: number | undefined; maxVolume?: number | undefined }) {
  if (!settingsUI.state.audio) return null

  const min = minVolume ?? -30
  const max = maxVolume ?? 12
  const snapThreshold = 1
  const defaultValue = 0
  const stateValue = settingsUI.state.audio[channel]
  const value = stateValue > 0 ? gainToDecibels(stateValue) : min

  const onInput = (e: JSX.TargetedEvent<HTMLInputElement, Event>) => {
    if (!(e.target instanceof HTMLInputElement)) return
    let parsedValue = parseFloat(e.target.value)
    if (parsedValue > -snapThreshold && parsedValue < snapThreshold) {
      parsedValue = defaultValue
    }
    const newValue = parsedValue > min ? decibelsToGain(parsedValue) : 0
    settingsUI.onVolumeChange(channel, newValue)
  }

  const onDoubleClick = (_e: JSX.TargetedEvent<HTMLInputElement, Event>) => {
    settingsUI.onVolumeChange(channel, 1)
  }

  const display = value <= min ? `${label} (muted)` : label

  return (
    <>
      <dt>{display}</dt>
      <dd>
        <input type="range" step={0.25} {...{ onInput, onDoubleClick, min, max, value }} />
      </dd>
    </>
  )
}

function gainToDecibels(value: number) {
  return 20 * (Math.LOG10E * Math.log(value))
}

function decibelsToGain(value: number) {
  return Math.exp(value / (Math.LOG10E * 20))
}
