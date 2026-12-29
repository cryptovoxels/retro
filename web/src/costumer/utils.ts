import { studioLight } from '../helpers/scenes'
import type { Costume, Fit } from '../../../common/messages/costumes'
import { invalidateUrl } from '../helpers/cached-fetch'
import { app } from '../state'
import { PanelType } from '../components/panel'

const parts: Record<string, string> = { spine: 'Waist', spine1: 'Torso', spine2: 'Chest', headtop_end: 'Top of head', upleg: 'thigh', leg: 'shin', toebase: 'toes', toe_end: 'toe tip' }

export function part(bone: string) {
  const side = bone.match(/^(left|right)/)?.[0] || ''
  const name = bone.slice(side.length)
  return (side ? side[0].toUpperCase() + side.slice(1) + ' ' : '') + (parts[name] || (side ? name : name.charAt(0).toUpperCase() + name.slice(1)))
}

export function mirrorFit(fit: Fit, from: BABYLON.Bone, to: BABYLON.Bone): Fit {
  // Reflect in the rig's bind pose. The two limbs have slightly different joint angles.
  const flip = BABYLON.Matrix.Scaling(-1, 1, 1)
  const across = BABYLON.Matrix.Invert(from.getAbsoluteInverseBindMatrix()).multiply(flip).multiply(to.getAbsoluteInverseBindMatrix())
  const [x, y, z] = fit.rotation.map(BABYLON.Tools.ToRadians)
  const rotation = flip.multiply(BABYLON.Matrix.RotationYawPitchRoll(y, x, z)).multiply(across)
  return {
    position: BABYLON.Vector3.TransformCoordinates(BABYLON.Vector3.FromArray(fit.position), across).asArray(),
    rotation: BABYLON.Quaternion.FromRotationMatrix(rotation).toEulerAngles().asArray().map(BABYLON.Tools.ToDegrees),
    scaling: [-fit.scaling[0], fit.scaling[1], fit.scaling[2]],
  }
}

export async function downloadVrm(costume?: Costume | null) {
  if (!costume) return
  try {
    const snapshot = structuredClone(costume)
    const { costumeVrm } = await import('./vrm')
    const bytes = await costumeVrm(snapshot)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }))
    a.download = (snapshot.name || 'costume-' + snapshot.id) + '.vrm'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  } catch (e) {
    console.error('VRM export failed', e)
    app.showSnackbar('Could not export VRM. Check the skin and wearables.', PanelType.Warning)
  }
}

export const fetchParams = {
  headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  credentials: 'include',
} as const

export function clearCostumes() {
  return invalidateUrl(`/api/avatars/${app.state.wallet?.toLowerCase()}*`)
}

function applyCostume(costume: Costume) {
  const manager = window.connector?.persona?.avatar?.attachmentManager
  if (manager) manager.generateCostume(costume)
  else app.setState({ costume })
  window.connector?.sendChangeCostume(costume.id)
}

export async function saveCostume(costume: Costume) {
  const attachments = costume.attachments?.filter((a) => a.wid).map(({ bone, wid, position, rotation, scaling }) => ({ bone, wid, position, rotation, scaling })) ?? []
  const clean = { ...costume, attachments }
  const res = await fetch(`/api/costumes/${costume.id}`, { ...fetchParams, method: 'PUT', body: JSON.stringify(clean) })
  if (!res.ok || !(await res.json()).success) throw new Error('Could not save costume')
  await clearCostumes()
  if (app.state.costume?.id === costume.id && !window.connector?.persona?.avatar?.src) applyCostume(clean)
}

export async function wearCostume(costume: Costume) {
  const res = await fetch('/api/avatar/appearance', { ...fetchParams, method: 'POST', body: JSON.stringify({ costume_id: costume.id, src: null }) })
  if (!res.ok || !(await res.json()).success) throw new Error('Could not wear costume')
  await clearCostumes()
  window.connector?.persona?.avatar?.clearPreview(null)
  applyCostume(costume)
}

export function setupGizmos(scene: BABYLON.Scene, onDragEnd: () => void) {
  const gizmoManager = new BABYLON.GizmoManager(scene, 3.5)
  gizmoManager.positionGizmoEnabled = true
  gizmoManager.rotationGizmoEnabled = true
  gizmoManager.scaleGizmoEnabled = false
  gizmoManager.boundingBoxGizmoEnabled = true
  gizmoManager.usePointerToAttachGizmos = false

  // Handle all the drag events gizmos support
  if (!gizmoManager.gizmos.positionGizmo || !gizmoManager.gizmos.rotationGizmo) {
    throw new Error('gizmos not found')
  }
  gizmoManager.gizmos.positionGizmo.xGizmo.dragBehavior.onDragEndObservable.add(onDragEnd)
  gizmoManager.gizmos.positionGizmo.yGizmo.dragBehavior.onDragEndObservable.add(onDragEnd)
  gizmoManager.gizmos.positionGizmo.zGizmo.dragBehavior.onDragEndObservable.add(onDragEnd)
  gizmoManager.gizmos.positionGizmo.scaleRatio = 0.8

  gizmoManager.gizmos.rotationGizmo.xGizmo.dragBehavior.onDragEndObservable.add(onDragEnd)
  gizmoManager.gizmos.rotationGizmo.yGizmo.dragBehavior.onDragEndObservable.add(onDragEnd)
  gizmoManager.gizmos.rotationGizmo.zGizmo.dragBehavior.onDragEndObservable.add(onDragEnd)
  gizmoManager.gizmos.rotationGizmo.scaleRatio = 0.6
  gizmoManager.gizmos.rotationGizmo.updateGizmoRotationToMatchAttachedMesh = false

  if (gizmoManager.gizmos.boundingBoxGizmo) {
    gizmoManager.gizmos.boundingBoxGizmo.scaleRatio = 0.8
    gizmoManager.gizmos.boundingBoxGizmo.scaleBoxSize = 0.03
    gizmoManager.gizmos.boundingBoxGizmo.rotationSphereSize = 0
    gizmoManager.gizmos.boundingBoxGizmo.onScaleBoxDragEndObservable.add(onDragEnd)
  }

  const positionGizmo = document.getElementById('gizmo-position')
  if (!positionGizmo) {
    throw new Error('positionGizmo not found')
  }

  positionGizmo.addEventListener('click', () => {
    gizmoManager.positionGizmoEnabled = true
    gizmoManager.rotationGizmoEnabled = false
    gizmoManager.boundingBoxGizmoEnabled = false
  })

  const rotationGizmo = document.getElementById('gizmo-rotation')

  if (!rotationGizmo) {
    throw new Error('rotationGizmo not found')
  }

  rotationGizmo.addEventListener('click', () => {
    gizmoManager.positionGizmoEnabled = false
    gizmoManager.rotationGizmoEnabled = true
    gizmoManager.boundingBoxGizmoEnabled = false
  })

  const scaleGizmo = document.getElementById('gizmo-scale')

  if (!scaleGizmo) {
    throw new Error('scaleGizmo not found')
  }

  scaleGizmo.addEventListener('click', () => {
    gizmoManager.positionGizmoEnabled = false
    gizmoManager.rotationGizmoEnabled = false
    gizmoManager.boundingBoxGizmoEnabled = true
  })

  gizmoManager.positionGizmoEnabled = true
  gizmoManager.rotationGizmoEnabled = false
  gizmoManager.boundingBoxGizmoEnabled = false

  return gizmoManager
}

export function setupScene(canvas: HTMLCanvasElement, engine: BABYLON.Engine, onClick: 'studio' | ((mesh: BABYLON.AbstractMesh | undefined) => void)): BABYLON.Scene {
  const scene = new BABYLON.Scene(engine)
  scene.clearColor = new BABYLON.Color4(0, 0.6, 0.8, 1)

  if (onClick !== 'studio') {
    const pointerDown = new BABYLON.Vector2()
    let pointerMoved = false

    scene.onPointerObservable.add(
      (evt) => {
        switch (evt.type) {
          case BABYLON.PointerEventTypes.POINTERDOWN:
            pointerMoved = false
            pointerDown.set(evt.event.clientX, evt.event.clientY)
            break

          case BABYLON.PointerEventTypes.POINTERUP:
            if (pointerMoved || evt.event.button != 0) {
              return
            }

            onClick((evt.pickInfo?.hit && evt.pickInfo.pickedMesh) || undefined)
            break

          case BABYLON.PointerEventTypes.POINTERMOVE:
            if (pointerMoved) {
              break
            }

            const i = pointerDown.subtract(new BABYLON.Vector2(evt.event.clientX, evt.event.clientY)).length()

            // more than 8 pixels
            if (i > 8) {
              pointerMoved = true
            }

            break
        }
      },
      BABYLON.PointerEventTypes.POINTERDOWN + BABYLON.PointerEventTypes.POINTERUP + BABYLON.PointerEventTypes.POINTERMOVE,
    )
  }

  // The idle animation faces the opposite direction from the editor rig.
  const front = onClick === 'studio' ? 1 : -1
  const camera = new BABYLON.ArcRotateCamera('Camera', (front * Math.PI) / 2, 1.45, 2.8, new BABYLON.Vector3(0, 1, 0), scene)
  camera.attachControl(canvas, true)
  camera.lowerRadiusLimit = 0.5
  camera.upperRadiusLimit = 8
  camera.wheelPrecision = 30
  camera.panningInertia = 0
  camera.panningSensibility = 350
  camera.inertialRadiusOffset = 0
  camera.minZ = 0.003

  studioLight(scene, front)
  if (onClick === 'studio') {
    const bg = BABYLON.Color3.FromHexString(getComputedStyle(canvas).getPropertyValue('--hover').trim())
    scene.clearColor = BABYLON.Color4.FromColor3(bg)
  }

  scene.fogEnabled = true
  scene.fogMode = BABYLON.Scene.FOGMODE_EXP2
  scene.fogDensity = 0.06
  scene.fogColor = scene.clearColor as any
  scene.fogStart = 10
  scene.fogEnd = 40

  addCostumerGround(scene, onClick === 'studio')

  return scene
}

/** Infinite-ish studio floor (128 plane, 1024 repeats). */
function addCostumerGround(scene: BABYLON.Scene, studio: boolean): void {
  if (scene.getMeshByName('costumer/ground')) {
    return
  }

  const planeSize = 64
  const ground = BABYLON.MeshBuilder.CreateGround('costumer/ground', { width: planeSize, height: planeSize, subdivisions: 2 }, scene)
  ground.position.y = 0
  ground.isPickable = false

  const tex = new BABYLON.Texture('/textures/grid.png', scene)
  // const tileRepeats = Math.round(1024 * (planeSize / 128))
  tex.uScale = 256
  tex.vScale = 256
  tex.uOffset = 0.5
  tex.vOffset = 0.5

  const mat = new BABYLON.StandardMaterial('costumer/ground-mat', scene)
  mat.disableLighting = true
  mat.diffuseTexture = tex
  mat.emissiveColor = new BABYLON.Color3(0.9, 0.9, 0.9)
  mat.diffuseColor.set(1, 1, 1)
  mat.specularColor.set(0, 0, 0)
  mat.zOffset = -1
  if (studio) mat.alpha = 0.12

  ground.material = mat
}

export const pending = (f: (e: Event) => Promise<void>) => {
  // Returns a function that disables the clicked element until the async function f returns

  return async (e: Event) => {
    const el = e.target as HTMLButtonElement

    if (el.nodeName == 'A' && el.getAttribute('href') == '#') {
      e.preventDefault()
    }
    if (el.nodeName === 'BUTTON') {
      e.preventDefault() // required for firefox, buttons seem to navigate by default
    }

    el.disabled = true
    // el.classList.add('pending')

    try {
      await f(e)
    } finally {
      el.disabled = false
    }
    // el.classList.remove('pending')
  }
}
