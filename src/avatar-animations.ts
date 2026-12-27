export enum Animations {
  Idle = 0,
  Wave = 1,
  Walk = 2,
  Dance = 3,
  Run = 4,
  Floating = 5,
  Sitting = 6,
  Spin = 7,
  Savage = 8,
  Kick = 9,
  Uprock = 10,
  Floss = 11,
  Backflip = 12,
  Celebration = 13,
  Orange = 14,
  Hype = 15,
  Shocked = 16,
  Wipe = 17,
  Applause = 18,
  Jump = 19,
  Flyingkick = 20,
  Tpose = 21,
  Reject = 22,
}

export function AnimationYOffset(animation: Animations): number {
  if (animation === Animations.Sitting) {
    return -0.8
  }
  return 0
}

/** Emotes/dances to mirror when following someone in a conga line (not locomotion/base poses). */
export function isCongaSyncedDance(a: Animations): boolean {
  switch (a) {
    case Animations.Wave:
    case Animations.Dance:
    case Animations.Spin:
    case Animations.Savage:
    case Animations.Kick:
    case Animations.Uprock:
    case Animations.Floss:
    case Animations.Backflip:
    case Animations.Celebration:
    case Animations.Orange:
    case Animations.Hype:
    case Animations.Shocked:
    case Animations.Wipe:
    case Animations.Applause:
    case Animations.Jump:
    case Animations.Flyingkick:
    case Animations.Reject:
      return true
    default:
      return false
  }
}

/** Mixamo short bone name (lowercase, after strip) -> VRM 1.0 humanoid bone name. */
export const MIXAMO_TO_HUMANOID: Record<string, string> = {
  hips: 'hips',
  spine: 'spine',
  spine1: 'chest',
  spine2: 'upperChest',
  neck: 'neck',
  head: 'head',
  leftshoulder: 'leftShoulder',
  leftarm: 'leftUpperArm',
  leftforearm: 'leftLowerArm',
  lefthand: 'leftHand',
  rightshoulder: 'rightShoulder',
  rightarm: 'rightUpperArm',
  rightforearm: 'rightLowerArm',
  righthand: 'rightHand',
  leftupleg: 'leftUpperLeg',
  leftleg: 'leftLowerLeg',
  leftfoot: 'leftFoot',
  lefttoebase: 'leftToes',
  rightupleg: 'rightUpperLeg',
  rightleg: 'rightLowerLeg',
  rightfoot: 'rightFoot',
  righttoebase: 'rightToes',
  lefthandthumb1: 'leftThumbMetacarpal',
  lefthandthumb2: 'leftThumbProximal',
  lefthandthumb3: 'leftThumbDistal',
  lefthandindex1: 'leftIndexProximal',
  lefthandindex2: 'leftIndexIntermediate',
  lefthandindex3: 'leftIndexDistal',
  lefthandmiddle1: 'leftMiddleProximal',
  lefthandmiddle2: 'leftMiddleIntermediate',
  lefthandmiddle3: 'leftMiddleDistal',
  lefthandring1: 'leftRingProximal',
  lefthandring2: 'leftRingIntermediate',
  lefthandring3: 'leftRingDistal',
  lefthandpinky1: 'leftLittleProximal',
  lefthandpinky2: 'leftLittleIntermediate',
  lefthandpinky3: 'leftLittleDistal',
  righthandthumb1: 'rightThumbMetacarpal',
  righthandthumb2: 'rightThumbProximal',
  righthandthumb3: 'rightThumbDistal',
  righthandindex1: 'rightIndexProximal',
  righthandindex2: 'rightIndexIntermediate',
  righthandindex3: 'rightIndexDistal',
  righthandmiddle1: 'rightMiddleProximal',
  righthandmiddle2: 'rightMiddleIntermediate',
  righthandmiddle3: 'rightMiddleDistal',
  righthandring1: 'rightRingProximal',
  righthandring2: 'rightRingIntermediate',
  righthandring3: 'rightRingDistal',
  righthandpinky1: 'rightLittleProximal',
  righthandpinky2: 'rightLittleIntermediate',
  righthandpinky3: 'rightLittleDistal',
}

// Woody binds with arms 45 degrees down. VRM binds in a T-pose.
export function armLift(name: string) {
  if (!/^(left|right)(arm|forearm|hand)/.test(name)) return 0
  return name.startsWith('left') ? Math.PI / 4 : -Math.PI / 4
}

type WoodyRest = {
  world: BABYLON.Quaternion
  parentWorld: BABYLON.Quaternion
}

// Wave is Z-up. Hold the rig's standing pose instead of inheriting hip tilt from the last clip.
function waveRest(track: BABYLON.TargetedAnimation, bone: BABYLON.TransformNode) {
  if (!/^(hips|spine[12]?|neck|head)$/.test(track.target.name)) return false
  const prop = track.animation.targetProperty
  if (prop === 'rotationQuaternion' || (prop === 'position' && track.target.name === 'hips')) {
    track.target = bone
    track.animation = track.animation.clone()
    track.animation.setKeys([{ frame: 0, value: bone[prop]?.clone() ?? BABYLON.Quaternion.Identity() }])
  }
  return true
}

export class AvatarAnimations {
  static rootAnimationGroups: BABYLON.AnimationGroup[] = []
  static woodyRest: Record<string, WoodyRest> | null = null
  static woodyHipsHeight = 1
  private static vrmRotations = new WeakMap<BABYLON.Animation, BABYLON.Animation>()
  animationGroups: (BABYLON.AnimationGroup | undefined)[] = []
  activeAnimationGroup: BABYLON.AnimationGroup | undefined

  private _state: Animations | null = null

  public get state() {
    return this._state ?? Animations.Idle
  }

  public set state(v: Animations) {
    this._state = v
  }

  public get name() {
    if (this._state === null) {
      return ''
    }
    return Animations[this._state]
  }

  public is(v: Animations): boolean {
    return this._state == v
  }

  public dispose() {
    this.animationGroups.forEach((g) => {
      if (!g) return
      g.stop()
      g.dispose()
    })
  }

  public set(v: Animations): boolean | undefined {
    // A network update can set the walk state before the VRM clips are ready.
    if (this._state === v && this.activeAnimationGroup) {
      return false
    }
    this.state = v

    this.activeAnimationGroup?.stop()
    this.activeAnimationGroup = this.animationGroups.find((ag) => ag?.name === this.name)

    let speedRatio = 1.0
    // @todo this is not a very elegant way of doing it, change to use the velocity in relation to the forward facing
    // direction and that would allow running speed and walking/running backwards. Ideally animation stride length
    // would be another scaling factor
    if (this.state === Animations.Walk) {
      speedRatio = 2.0 // handcrafted number that doesnt look too crap at the moment
    }
    let loop = true

    if (!this.activeAnimationGroup) return
    // These animations are just one-shot (no looping) and need to be slowed down to match amount of time avatar is airborne
    if (['Flyingkick', 'Jump'].includes(this.activeAnimationGroup.name)) {
      loop = false
      speedRatio = 0.4
    }

    this.activeAnimationGroup.start(loop, speedRatio)
  }

  /**
   * Copy a group of animations from the skeleton to the destination Mesh.
   * @param {BABYLON.Mesh} from the from mesh
   * @returns {BABYLON.AnimationGroup[]}
   */
  copy(from: BABYLON.Skeleton) {
    AvatarAnimations.cacheWoodyRest(from)
    // to avoid a loop-in-a-loop we make a lookup hash for any node having a mixamoring name
    const lookup: Record<string, BABYLON.TransformNode> = {}
    from.bones.forEach((bone) => {
      lookup[bone.name] = bone.getTransformNode()!
    })
    const groups: BABYLON.AnimationGroup[] = []
    AvatarAnimations.rootAnimationGroups.forEach((anim) => {
      //const group = anim.clone(anim.name, (target) => lookup[target.name]) as BABYLON.AnimationGroup
      const group = anim.clone(anim.name)
      if (!group) {
        return
      }
      group.targetedAnimations.forEach((targetedAnimationsKey) => {
        targetedAnimationsKey.animation.blendingSpeed = 0.1
        targetedAnimationsKey.animation.enableBlending = true
        const boneNode = lookup[targetedAnimationsKey.target.name]
        if (!!boneNode) {
          if (anim.name === 'Wave' && waveRest(targetedAnimationsKey, boneNode)) return
          if (boneNode!.id.split('.')[0] == 'Clone of hips') {
            // If its the hip bone, copy bone rotation and position (everything BUT scaling)
            if (targetedAnimationsKey.animation.targetProperty != 'scaling') {
              targetedAnimationsKey.target = boneNode
            }
          } else {
            // Only copy bone rotation
            if (targetedAnimationsKey.animation.targetProperty == 'rotationQuaternion') {
              targetedAnimationsKey.target = boneNode
            }
          }
        }
      })
      groups.push(group)
    })
    this.animationGroups = groups
  }

  /** Cache Woody bind-pose world quats for Mixamo->VRM retarget. */
  static cacheWoodyRest(skeleton: BABYLON.Skeleton) {
    if (AvatarAnimations.woodyRest) return
    skeleton.computeAbsoluteTransforms()
    const rest: Record<string, WoodyRest> = {}
    for (const bone of skeleton.bones) {
      const name = bone.name.toLowerCase()
      const world = new BABYLON.Quaternion()
      bone.getAbsoluteTransform().decompose(undefined, world)
      const lift = armLift(name)
      if (lift) BABYLON.Quaternion.RotationAxis(BABYLON.Axis.Z, lift).multiplyToRef(world, world)
      const parent = bone.getParent()
      const parentWorld = parent && rest[parent.name.toLowerCase()]?.world
      rest[name] = { world, parentWorld: parentWorld || BABYLON.Quaternion.Identity() }
    }
    const hips = skeleton.bones.find((b) => b.name.toLowerCase() === 'hips')
    if (hips) AvatarAnimations.woodyHipsHeight = Math.max(0.1, hips.getAbsolutePosition().y)
    AvatarAnimations.woodyRest = rest
  }

  /**
   * Bind Mixamo animation clips onto a VRM skeleton via humanoid bone map.
   * Rotation keys are rest-pose corrected; hips position is scaled by height ratio.
   * Call cacheWoodyRest on a Woody skeleton first.
   */
  retargetVrm(from: BABYLON.Skeleton, humanoid: Record<string, string>, vrmHipsHeight: number) {
    const woodyRest = AvatarAnimations.woodyRest
    if (!woodyRest) {
      console.error('woody rest pose not cached; cannot retarget VRM')
      return
    }

    const byName: Record<string, BABYLON.TransformNode> = {}
    from.bones.forEach((bone) => {
      const tn = bone.getTransformNode()
      if (tn) byName[bone.name] = tn
    })

    const hipsScale = vrmHipsHeight / AvatarAnimations.woodyHipsHeight
    const groups: BABYLON.AnimationGroup[] = []

    for (const anim of AvatarAnimations.rootAnimationGroups) {
      const group = new BABYLON.AnimationGroup(anim.name, from.getScene())
      for (const { target, animation } of anim.targetedAnimations) {
        const name = target.name.toLowerCase()
        const bone = byName[humanoid[MIXAMO_TO_HUMANOID[name]]]
        const rest = woodyRest[name]
        if (!bone || !rest) continue
        const hips = name === 'hips' && animation.targetProperty === 'position'
        if (!hips && animation.targetProperty !== 'rotationQuaternion') continue

        const track = group.addTargetedAnimation(animation, target)
        if (anim.name === 'Wave' && waveRest(track, bone)) continue
        track.target = bone
        const cached = AvatarAnimations.vrmRotations.get(animation)
        if (cached) {
          track.animation = cached
          continue
        }

        // Group clones share keys. Only hip translation varies between VRMs.
        const clip = animation.clone(true)
        track.animation = clip
        clip.blendingSpeed = 0.1
        clip.enableBlending = true
        if (hips) {
          for (const { value } of clip.getKeys()) {
            value.set(bone.position.x - value.x * hipsScale, value.y * hipsScale, bone.position.z - value.z * hipsScale)
          }
          continue
        }

        const invRest = rest.world.invert()
        for (const { value: q } of clip.getKeys()) {
          rest.parentWorld.multiplyToRef(q, q)
          q.multiplyInPlace(invRest)
          // Express Woody's +Z motion in the -Z frame of VRM 0.x.
          q.x = -q.x
          q.z = -q.z
        }
        AvatarAnimations.vrmRotations.set(animation, clip)
      }
      groups.push(group)
    }
    this.animationGroups = groups
  }
}

export async function loadAnimation(scene: BABYLON.Scene): Promise<void> {
  const basicAnimationsPromise = loadBasicAnimations(scene)

  const EXTRA_AVATAR_ANIMATIONS = ['Wave', 'Sitting', 'Spin', 'Savage', 'Kick', 'Uprock', 'Floss', 'Backflip', 'Celebration', 'Orange', 'Hype', 'Shocked', 'Wipe', 'Applause', 'Reject'] as const
  const extraAnimationsPromise = Promise.all(EXTRA_AVATAR_ANIMATIONS.map((name) => loadExtraAnimation(scene, name)))

  const [basicAnimations, extraAnimations] = await Promise.all([basicAnimationsPromise, extraAnimationsPromise])

  AvatarAnimations.rootAnimationGroups = [...basicAnimations, ...extraAnimations]
}

const loadBasicAnimations = (scene: BABYLON.Scene): Promise<ReadonlyArray<BABYLON.AnimationGroup>> => loadAnimations(scene, 'all-actions')

const loadExtraAnimation = async (scene: BABYLON.Scene, name: string): Promise<BABYLON.AnimationGroup> => {
  const animationGroups = await loadAnimations(scene, name)

  const animationGroup = animationGroups[0]
  animationGroup.name = name // e.g. 'Floss'

  return animationGroup
}

const loadAnimations = async (scene: BABYLON.Scene, glbName: string): Promise<ReadonlyArray<BABYLON.AnimationGroup>> => {
  const imported = await BABYLON.SceneLoader.ImportMeshAsync(null, '/animations/', `${glbName.toLowerCase()}.glb`, scene)

  // Discard any meshes - we just want the animations
  imported.meshes.forEach((m) => m.dispose())

  return imported.animationGroups
}
