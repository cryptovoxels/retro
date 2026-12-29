import { createEngine } from '../../../common/helpers/utils'
import { isMobile } from '../../../common/helpers/detector'

export const createWearableScene = async (canvasOrContext: HTMLCanvasElement | OffscreenCanvas) => {
  const engine = await createEngine(canvasOrContext)
  const scene = new BABYLON.Scene(engine)
  scene.clearColor.set(1, 0, 0.6, 1)

  const background = new BABYLON.Scene(engine)
  background.createDefaultCamera()

  const camera = new BABYLON.ArcRotateCamera('wearable-camera', Math.PI / 2, Math.PI / 3, 1, new BABYLON.Vector3(0, 0, 0), scene)
  camera.lowerRadiusLimit = camera.upperRadiusLimit = camera.radius
  camera.minZ = 0.01
  camera.useAutoRotationBehavior = true
  if (camera.autoRotationBehavior) {
    camera.autoRotationBehavior.idleRotationSpeed = 0.75
  }
  camera.attachControl(canvasOrContext, true)

  studioLight(scene)

  scene.setActiveCameraByName('wearable-camera')

  return { engine, scene, background }
}

export const resizeWatcher = (window: Window, engine: BABYLON.Engine) => {
  window.addEventListener('resize', () => engine?.resize(), { passive: true })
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

export function studioLight(scene: BABYLON.Scene, front = 1) {
  const light = new BABYLON.HemisphericLight('studio', new BABYLON.Vector3(0.4, 1, front * 0.65), scene)
  light.groundColor = light.diffuse.scale(0.55)
  light.specular.setAll(0)
}

export function setupScene(canvas: HTMLCanvasElement, engine: BABYLON.Engine, onClick?: (mesh: BABYLON.AbstractMesh | undefined) => void): BABYLON.Scene {
  const scene = new BABYLON.Scene(engine)
  scene.clearColor = new BABYLON.Color4(1, 1, 1, 1)

  if (onClick) {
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

  // Camera
  const camera = new BABYLON.ArcRotateCamera('Camera', -1.57, 1.4, 2.4, new BABYLON.Vector3(0, 1, 0), scene)
  camera.attachControl(canvas, true)
  camera.lowerRadiusLimit = 0.5
  camera.upperRadiusLimit = 8
  camera.wheelPrecision = 30
  camera.panningInertia = 0
  camera.panningSensibility = 350
  camera.inertialRadiusOffset = 0
  camera.minZ = 0.003

  studioLight(scene, -1)

  const hl = new BABYLON.HighlightLayer('selected', scene, { isStroke: true })
  hl.innerGlow = false
  hl.outerGlow = true

  const size = 0.2
  hl.blurHorizontalSize = size
  hl.blurVerticalSize = size

  return scene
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

    const costumer = document.querySelector<HTMLDivElement>('div.costumer')
    if (!costumer) {
      console.warn('No costumer div found')
    } else {
      costumer.style.pointerEvents = 'not-allowed'
    }

    el.disabled = true
    el.classList.add('pending')

    await Promise.resolve(f(e))

    el.disabled = false
    el.classList.remove('pending')

    if (costumer) costumer.style.pointerEvents = 'auto'
  }
}
