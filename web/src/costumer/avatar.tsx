import { Component } from 'preact'
import { applySkin } from '../../../common/helpers/utils'
import { Costume } from '../../../common/messages/costumes'

interface Props {
  costume: Costume | null
  children?: any
  scene: BABYLON.Scene
  dance?: string
  headshot?: boolean
  preview?: boolean
  onReady?: (mesh: BABYLON.Mesh) => void
  onError?: () => void
}

interface State {
  loaded: boolean
}

export default class Avatar extends Component<Props, State> {
  private material: BABYLON.Nullable<BABYLON.StandardMaterial> = null
  private meshes: BABYLON.Nullable<BABYLON.AbstractMesh>[] = []
  private boneMeshes: BABYLON.Nullable<BABYLON.AbstractMesh>[] = []
  state: State = {
    loaded: false,
  }

  componentDidMount() {
    this.generateAvatar().then(() => this.setState({ loaded: true }), this.props.onError)
  }

  componentDidUpdate(previousProps: Readonly<Props>): void {
    if (previousProps.dance != this.props.dance) {
      this.dispose()
      this.generateAvatar()
    } else if (this.material && previousProps.costume?.skin !== this.props.costume?.skin) {
      applySkin(this.material, this.props.costume?.skin)
    }
  }

  componentWillUnmount() {
    this.dispose()
  }

  private dispose() {
    this.material?.dispose(false, true)
    this.meshes.forEach((m) => m?.dispose(false, true))
    this.boneMeshes.forEach((m) => m?.dispose(false, true))
  }

  get headshot() {
    return this.props.headshot === true
  }

  generateAvatar() {
    const scene = this.props.scene

    return new Promise<void>((resolve, reject) => {
      BABYLON.SceneLoader.ImportMesh(
        null,
        `/models/`,
        'avatar.glb',
        scene,
        (meshes, particleSystems, skeletons, animationGroups) => {
          this.dispose()

          const material = new BABYLON.StandardMaterial(`material/costume`, scene)
          material.diffuseColor.setAll(0.82)
          material.specularPower = 1000
          this.material = material

          this.meshes = meshes
          const mesh = meshes[0] as BABYLON.Mesh
          mesh.id = `costume/${this.props.costume?.id}`
          mesh.visibility = 0
          mesh.isPickable = false

          const armature = meshes[1] as BABYLON.Mesh
          armature.material = material
          armature.applyFog = false
          armature.isPickable = false

          applySkin(material, this.props.costume?.skin)

          const skeleton = skeletons[0]

          // @ts-expect-error for debugging?
          window['skeleton'] = skeleton

          const bones = skeleton.bones.filter((b: BABYLON.Bone) => !b.name.match(/index/i))
          const hips = bones[0]
          hips.getTransformNode()?.rotate(BABYLON.Axis.Y, Math.PI)

          bones.forEach((b) => {
            if (this.props.onReady || this.props.preview) return
            const m = BABYLON.MeshBuilder.CreateDisc(`bonesphere:${b.name}`, { radius: 0.07, tessellation: 28 }, scene)
            this.boneMeshes.push(m)
            m.id = 'bonesphere'
            m.attachToBone(b, armature)
            m.metadata = b.name.replace(/^.+:/, '')
            m.isPickable = true
            m.billboardMode = BABYLON.AbstractMesh.BILLBOARDMODE_ALL
            const mat = new BABYLON.StandardMaterial(b.name, scene)
            mat.emissiveColor.set(0.75, 0.75, 0.78)
            mat.disableLighting = true
            mat.alpha = 0.55
            mat.blockDirtyMechanism = true
            m.material = mat
            // m.renderingGroupId = 2
            m.setEnabled(true)
          })

          this.setState({ loaded: true })

          if (this.headshot) {
            for (let a of animationGroups) {
              a.stop()
            }

            return
          }

          const shadow = BABYLON.Mesh.CreatePlane('shadow', 1, scene)
          const m = new BABYLON.StandardMaterial('shadow', scene)
          m.diffuseTexture = new BABYLON.Texture('/textures/shadow-blob.png?nonce', scene)
          m.diffuseTexture.hasAlpha = false
          m.emissiveColor.set(1, 1, 1)
          m.fogEnabled = false
          m.alphaMode = BABYLON.Engine.ALPHA_MULTIPLY
          m.alpha = 0.9
          shadow.material = m
          shadow.rotation.x = Math.PI / 2
          shadow.scaling.x = 1
          shadow.scaling.y = 1
          shadow.position.y = 0.01
          shadow.setParent(armature) // .attachToBone(hips, armature)

          if (!this.props.dance) {
            return resolve()
          }

          // these 'natural' animations are all located in the same file and needs special handling
          const naturalAnimations = ['dance', 'floating', 'flyingkick', 'idle', 'jump', 'run', 'walk']
          let sceneFileName = `${this.props.dance?.toLowerCase()}.glb`
          if (naturalAnimations.includes(this.props.dance.toLowerCase())) {
            sceneFileName = 'all-actions.glb'
          }
          BABYLON.SceneLoader.ImportMeshAsync(null, '/animations/', sceneFileName, scene)
            .then((imported) => {
              imported.meshes.forEach((m) => m.dispose())
              const groups = this.copy(imported.animationGroups, skeleton)
              const found = groups.find((ag) => ag.name.toLowerCase() === this.props.dance?.toLowerCase())
              const animation = found || groups[0]
              animation.play()
              animation.loopAnimation = true
              const parent = new BABYLON.TransformNode('transform', scene)
              mesh.parent = parent
              parent.rotation.y = Math.PI
              if (this.props.onReady) {
                animation.goToFrame(animation.from)
                animation.pause()
                scene.onAfterRenderObservable.addOnce(() => this.props.onReady?.(armature))
              }
              resolve()
            })
            .catch(reject)
        },
        undefined,
        reject,
      )
    })
  }

  copy(groups: BABYLON.AnimationGroup[], target: BABYLON.Skeleton) {
    const lookup: Record<string, BABYLON.Nullable<BABYLON.TransformNode>> = {}
    target.bones.forEach((bone) => (lookup[bone.name] = bone.getTransformNode()))

    groups.forEach((group) => {
      group.targetedAnimations.forEach((targetedAnimationsKey) => {
        targetedAnimationsKey.animation.blendingSpeed = 0.1
        // Blending from the bind pose spins the preview around on load.
        targetedAnimationsKey.animation.enableBlending = !this.props.preview
        const boneNode = lookup[targetedAnimationsKey.target.name]
        if (!boneNode) {
          return
        }

        if (boneNode.id.split('.')[0] == 'Clone of origami:Hips') {
          // If it's the hip bone, copy bone rotation and position (everything BUT scaling)
          if (targetedAnimationsKey.animation.targetProperty != 'scaling') {
            targetedAnimationsKey.target = boneNode
          }
        } else {
          // Only copy bone rotation
          if (targetedAnimationsKey.animation.targetProperty == 'rotationQuaternion') {
            targetedAnimationsKey.target = boneNode
          }
        }
      })
    })

    return groups
  }

  render() {
    return <div>{this.state.loaded && this.props.children}</div>
  }
}
