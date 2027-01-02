import RAPIER from '@dimforge/rapier3d-compat'
import { MAX_DT, physics, PLAYER_QUERY, Vec3 } from '../../physics/world'
const RADIUS = 0.2
export const EYE = 1.65 // eye height above the feet
const HALF = 0.6
const DROP = 0.95

const unchanged = (a: Vec3, b: Vec3, epsilon = 0.001) => Math.abs(a.x - b.x) < epsilon && Math.abs(a.y - b.y) < epsilon && Math.abs(a.z - b.z) < epsilon
const nonzero = (v: Vec3, epsilon = 0.001) => Math.abs(v.x) > epsilon || Math.abs(v.y) > epsilon || Math.abs(v.z) > epsilon

// tuning, metres per second
export const WALK = 6.9 // was defaultSpeed 0.88
export const RUN = 24.0 // was runSpeed 4.0
export const JUMP_SPEED = 6
export const HOP_SPEED = 3
export const GRAVITY = -9.8
export const WALK_HZ = 0.05

export type Motion = { hz: number; vy: number; impact: number }

// plain {x,y,z}: the lite renderer runs this without babylon
export default class PlayerBody {
  position: Vec3 = { x: 0, y: 0, z: 0 }
  motion: Motion = { hz: 0, vy: 0, impact: 0 }
  /** vehicles, pose balls, gateway: move straight, skip the world (implies no gravity) */
  noclip = false
  flying = true
  grounded = false
  /** controls holds this off until the parcels under us have colliders */
  gravity = true
  speed = WALK
  private body: RAPIER.RigidBody = undefined!
  private collider: RAPIER.Collider = undefined!
  private controller: RAPIER.KinematicCharacterController = undefined!
  private hit = new RAPIER.CharacterCollision()
  private ready = false
  private vel = new RAPIER.Vector3(0, 0, 0)
  private doubled = true
  private scratch: Vec3 = { x: 0, y: 0, z: 0 }
  private floorRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })

  hasFloor() {
    // Saved heights round to whole metres. Only count ground within half a metre of the feet.
    const origin = this.floorRay.origin
    origin.x = this.position.x
    origin.y = this.position.y - EYE + 0.5
    origin.z = this.position.z
    return !!physics()?.castRay(this.floorRay, 1, true, RAPIER.QueryFilterFlags.ONLY_FIXED, PLAYER_QUERY)
  }

  get blocker(): RAPIER.RigidBody | undefined {
    return this.ready ? this.body : undefined
  }

  private setup() {
    if (this.ready) return true
    const w = physics()
    if (!w) return false
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.position.x, this.position.y - DROP, this.position.z))
    this.collider = w.createCollider(RAPIER.ColliderDesc.roundCylinder(HALF, RADIUS, 0.05), this.body)
    this.controller = w.createCharacterController(0.05)
    this.controller.enableAutostep(0.6, 0.1, false)
    this.controller.setSlideEnabled(true)
    this.controller.setMinSlopeSlideAngle(0.01)
    // this.controller.enableSnapToGround(0.5)
    // this.controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180)
    this.ready = true
    return true
  }

  jump() {
    // const bump = 0.5
    // const t = this.body.translation()
    // this.body.setTranslation({ x: t.x, y: t.y + bump, z: t.z }, true)
    // this.position.set(t.x, t.y + bump, t.z)

    this.grounded = false
    this.vel.y = JUMP_SPEED
  }

  private writeMotion(hz: number, impact: number) {
    this.motion.hz = hz
    this.motion.vy = this.vel.y
    this.motion.impact = impact
  }

  private stuck = 0
  private rise = 0
  private spawnCheck = 0

  resetMotion(spawn = false) {
    this.spawnCheck = spawn ? 0.1 : 0
    this.grounded = false
    this.vel.x = this.vel.y = this.vel.z = this.rise = 0
  }

  /** move is unitless direction; speed is m/s; dt is seconds */
  step(move: Vec3, dt: number, instant = false): void {
    dt = Math.min(dt, MAX_DT)
    // Smooth acceleration and deceleration
    const t = instant ? 1 : 1 - Math.exp(-10 * dt)
    this.vel.x += (move.x * this.speed - this.vel.x) * t
    this.vel.z += (move.z * this.speed - this.vel.z) * t

    // Re-use scratch
    const d = this.scratch
    d.x = this.vel.x * dt
    d.y = move.y * this.speed * dt
    d.z = this.vel.z * dt

    if (this.noclip || !this.setup()) {
      this.grounded = false
      this.rise = 0
      this.position.x += d.x
      this.position.y += d.y
      this.position.z += d.z
      this.writeMotion(Math.hypot(d.x, d.z) / dt, 0)
      return
    }

    // Old seated Womps can put the feet through a floor. New colliders need a physics step before raycasts see them.
    if (this.spawnCheck > 0 && this.gravity && !this.flying) {
      this.spawnCheck -= dt
      Object.assign(this.floorRay.origin, this.position)
      const hit = physics()!.castRayAndGetNormal(this.floorRay, EYE, true, RAPIER.QueryFilterFlags.ONLY_FIXED, PLAYER_QUERY)
      if (hit && hit.timeOfImpact > 0 && hit.normal.y > 0.7) {
        this.position.y += EYE - hit.timeOfImpact
        this.spawnCheck = 0
      }
    }

    // Rapier only syncs the collider on world.step(), which can lag behind player updates.
    const at = { x: this.position.x, y: this.position.y + this.rise - DROP, z: this.position.z }
    this.body.setTranslation(at, true)
    this.collider.setTranslation(at)

    if (this.flying) {
      var y = d.y
    } else {
      var y = this.vel.y * dt
    }

    this.controller.computeColliderMovement(this.collider, { x: d.x, y: y, z: d.z }, undefined, PLAYER_QUERY)
    let stepped = this.controller.computedMovement()
    const next = { x: at.x + stepped.x, y: at.y + stepped.y, z: at.z + stepped.z }

    // Setting velocity
    // this.vel.y = (this.body.translation().y - next.y) / dt

    // console.log(stepped.y)

    this.grounded = !this.flying && this.gravity && this.controller.computedGrounded()
    const impact = this.grounded && stepped.y > y + 0.001 ? Math.max(0, -this.vel.y) : 0
    const n = this.controller.numComputedCollisions()

    if (n == 0 && this.gravity) {
      this.vel.y += GRAVITY * dt
    } else {
      this.vel.y = 0
    }

    // autostep teleports the body up in one frame; lag the reported position and let it catch up so the step animates like the drop does
    if (!this.flying && y <= 0 && stepped.y > 0) this.rise += stepped.y
    this.rise *= Math.exp(-10 * dt)

    this.body.setNextKinematicTranslation(next)
    this.position.x = next.x
    this.position.y = next.y + DROP - this.rise
    this.position.z = next.z
    this.writeMotion(Math.hypot(stepped.x, stepped.z) / dt, impact)
  }
}
