import { useEffect, useRef, useState } from 'preact/hooks'
import { Fit } from '../../../common/messages/costumes'
import { validVox } from '../../../common/vox-import/utils'
import Avatar from './avatar'
import { Wearable } from './wearable'
import { setupScene } from './utils'

export function initialFit(bone: string): Fit {
  return { position: [0, bone === 'head' ? 0.21 : 0, 0], rotation: [0, 0, 0], scaling: [0.5, 0.5, 0.5] }
}

type Props = {
  file?: File
  bone: string
  fit: Fit
  change: (fit: Fit) => void
  ready: (ok: boolean) => void
  locked: boolean
}

export function Fitting({ file, bone, fit, change, ready, locked }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [scene, setScene] = useState<BABYLON.Scene>()
  const [avatar, setAvatar] = useState<BABYLON.Mesh>()
  const [data, setData] = useState<ArrayBuffer>()
  const [error, setError] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const [close, zoom] = useState(true)
  const [fine, toggle] = useState(false)
  const camera = scene?.activeCamera as BABYLON.ArcRotateCamera
  const size = Math.round(fit.scaling[0] * 200)
  const failed = () => setUnavailable(true)

  useEffect(() => {
    const el = canvas.current!
    let engine: BABYLON.Engine
    const observer = new ResizeObserver(() => engine?.resize())
    try {
      engine = new BABYLON.Engine(el, true)
      observer.observe(el)
      const scene = setupScene(el, engine, 'studio')
      const camera = scene.activeCamera as BABYLON.ArcRotateCamera
      camera.panningSensibility = 0
      camera.beta = 1.45
      camera.alpha = -1
      camera.fov = 0.68
      engine.runRenderLoop(() => scene.render())
      setScene(scene)
    } catch {
      failed()
    }
    return () => {
      observer.disconnect()
      engine?.dispose()
    }
  }, [])

  useEffect(() => {
    if (!avatar) return
    const joint = avatar.skeleton?.bones.find((b) => b.name === bone)
    const target = close && joint ? joint.getAbsolutePosition(avatar) : new BABYLON.Vector3(0, 0.92, 0)
    if (close && bone === 'head') target.y += 0.13
    camera.setTarget(target, false, true)
    camera.radius = close ? 0.96 : 3
  }, [avatar, bone, close])

  useEffect(() => {
    if (!file) return
    let active = true
    setData(undefined)
    setError('')
    async function load(file: File) {
      if (!/\.vox$/i.test(file.name) || file.size > 10 * 1024 * 1024) return setError('Choose a .vox file up to 10 MB.')
      const bytes = await file.arrayBuffer()
      if (!active) return
      if (!validVox(bytes, true)) return setError('Use one .vox model with width + height + depth at most 96.')
      setData(bytes)
    }
    load(file).catch(() => active && setError('Could not read this file.'))
    return () => {
      active = false
    }
  }, [file])

  function drag(_: string, model: BABYLON.Mesh) {
    const mesh = model.parent as BABYLON.Mesh
    const behavior = new BABYLON.PointerDragBehavior()
    behavior.moveAttached = false
    behavior.onDragObservable.add(({ delta }) => {
      // Drag in the camera plane, save relative to the bone.
      const local = BABYLON.Vector3.TransformNormal(delta, BABYLON.Matrix.Invert(mesh.parent!.getWorldMatrix()))
      const position = mesh.position
        .add(local)
        .asArray()
        .map((n) => Math.max(-2, Math.min(2, Math.round(n * 1000) / 1000)))
      update.current?.(position)
    })
    model.addBehavior(behavior)
    ready(true)
  }

  const update = useRef<(position: number[]) => void>()
  update.current = (position) => {
    if (!locked) change({ ...fit, position })
  }

  return (
    <div>
      <div class="fitting">
        <canvas ref={canvas} aria-label="Wearable preview" />
        {scene && <Avatar scene={scene} costume={null} dance="Idle" onReady={setAvatar} onError={failed} />}
        {avatar && data && <Wearable data={data} scene={scene!} selected={false} attachment={{ ...fit, bone, wid: 'preview' }} onLoad={drag} onError={() => setError('Could not preview this model. Try another .vox file.')} />}
        <div>
          <button type="button" class={close ? 'active' : ''} aria-pressed={close} onClick={() => zoom(true)}>
            Close-up
          </button>
          <button type="button" class={!close ? 'active' : ''} aria-pressed={!close} onClick={() => zoom(false)}>
            Full body
          </button>
          {data && !locked && <small>Drag item to move</small>}
        </div>
        <div>
          <button type="button" aria-label="Turn left" disabled={!camera} onClick={() => (camera.alpha -= Math.PI / 4)}>
            &lt;
          </button>
          <small>Drag avatar to turn</small>
          <button type="button" aria-label="Turn right" disabled={!camera} onClick={() => (camera.alpha += Math.PI / 4)}>
            &gt;
          </button>
        </div>
      </div>
      {unavailable && <p role="alert">Could not load the avatar. Reload to try again.</p>}
      {error && <p role="alert">{error}</p>}
      {!locked && (
        <fieldset disabled={!data}>
          <div class="fit-row">
            <label for="wearable-size">Size</label>
            <input id="wearable-size" type="range" min="20" max="250" value={size} onInput={(e) => change({ ...fit, scaling: Array(3).fill(e.currentTarget.valueAsNumber / 200) })} />
            <output>{size}%</output>
            <button type="button" aria-expanded={fine} onClick={() => toggle(!fine)}>
              Fine tune
            </button>
          </div>
          {fine && (
            <>
              {(['position', 'rotation'] as const).map((axis) => {
                const factor = axis === 'position' ? 100 : 1
                const limit = axis === 'position' ? 200 : 360
                return (
                  <div class="f" key={axis}>
                    <span>{axis === 'position' ? 'Position (cm)' : 'Rotation (degrees)'}</span>
                    <div class="fit-row">
                      {fit[axis].map((v, i) => (
                        <label key={i}>
                          {'XYZ'[i]}
                          <input
                            type="number"
                            aria-label={axis + ' ' + 'XYZ'[i]}
                            min={-limit}
                            max={limit}
                            step="0.1"
                            value={Math.round(v * factor * 10) / 10}
                            onInput={(e) => {
                              const n = e.currentTarget.valueAsNumber
                              if (Number.isFinite(n) && Math.abs(n) <= limit) change({ ...fit, [axis]: fit[axis].map((old, j) => (j === i ? n / factor : old)) })
                            }}
                            onBlur={(e) => {
                              e.currentTarget.value = String(Math.round(v * factor * 10) / 10)
                            }}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )
              })}
              <button type="button" onClick={() => change(initialFit(bone))}>
                Reset fit
              </button>
            </>
          )}
        </fieldset>
      )}
    </div>
  )
}
