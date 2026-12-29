import { afterEach, expect, it, vi } from 'vitest'
import { uploadMedia } from '../common/helpers/upload-media'
import { postWomp, WompType } from '../src/ui/take-womp'
import { decode, encode, MessageType, type UpdateAvatarMessage, type WorldStateMessage } from '../common/messages'
import WompStick from '../src/controls/womp-stick'
import Stick from '../src/controls/utils/stick'
import * as mp from '../common/helpers/utils'
import * as world from '../common/utils'
import * as pool from '../src/mono-pool'
import { loadIndex, wompSpot } from '../src/monoworker/world'

vi.mock('../common/helpers/upload-media', () => ({ uploadMedia: vi.fn() }))
vi.mock('../src/ui/take-womp', async (original) => ({
  ...(await original<typeof import('../src/ui/take-womp')>()),
  collectMetadata: (scene: BABYLON.Scene) => ({ camera: scene.activeCamera?.name }),
  playShutter: vi.fn(),
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('sends the reviewed image and its tags through Womps and reports a rejected post', async () => {
  const photo = { coords: '17E,23S', parcel: { id: 123 }, metadata: { avatars: [], art: [] }, image: 'data:image/jpeg;base64,AA==' }
  const request = vi
    .fn()
    .mockResolvedValueOnce({ blob: () => new Blob(['photo']) })
    .mockResolvedValueOnce({ json: () => ({ success: false, message: 'Try again later' }) })
  vi.stubGlobal('fetch', request)
  vi.mocked(uploadMedia).mockResolvedValueOnce({ success: true, location: 'ugc://example/womp.jpg' })
  const result = await postWomp(photo as any, WompType.Broadcast)
  expect(uploadMedia).toHaveBeenCalledWith(expect.any(File), 'womps')
  expect(request.mock.calls[1][0]).toBe('/api/womps/create')
  expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({ parcel_id: 123, coords: photo.coords, metadata: photo.metadata, kind: 'broadcast' })
  expect(result).toMatchObject({ success: false, message: 'Try again later' })
})

it('relays only the stick pose through avatar updates, including drafts and stowing', () => {
  const avatar: UpdateAvatarMessage = {
    type: MessageType.updateAvatar,
    uuid: '11111111-1111-4111-8111-111111111111',
    animation: 2,
    grounded: true,
    position: [20, 3, 10],
    orientation: [0, 0, 0, 1],
  }
  for (const texasDraft of [true, false]) {
    for (const stick of [[0.5, -0.25, 0, 0.5, 0.25, 2], [0.5, -0.25, 0, 0.5, 0.25, 2, 0.25, -0.5, 0.5, 0], undefined]) {
      const result = decode(encode({ type: MessageType.worldState, avatars: [{ ...avatar, texasDraft, stick }] }))
      expect(result.type).toBe('success')
      if (result.type !== 'success') return
      const remote = (result.message as WorldStateMessage).avatars[0]
      expect(remote.stick).toEqual(stick)
      expect(!!remote.texasDraft).toBe(texasDraft)
    }
  }
})

it('frames a selfie, mirrors the prop on another player and captures only once after the timer', async () => {
  const engine = new BABYLON.NullEngine()
  const scene = new BABYLON.Scene(engine)
  const pos = new BABYLON.Vector3(17, 2, -23)
  const head = new BABYLON.FreeCamera('head', pos, scene)
  const hand = {
    pointer: new BABYLON.TransformNode('pointer', scene),
    getWorldPointerRayToRef(ray: BABYLON.Ray) {
      ray.origin.set(17.25, 1.5, -22.75)
      this.pointer.getDirectionToRef(BABYLON.Axis.Z, ray.direction)
    },
  }
  const avatar = { position: pos, orientation: new BABYLON.Vector3(0, Math.PI / 2, 0), show: vi.fn(), hide: vi.fn() }
  const controls = { persona: { position: pos, avatar }, grid: { currentOrNearestParcel: () => ({ id: 123 }) }, getCoords: () => '17E,23S' }
  const finish = vi.fn()
  const now = vi.spyOn(performance, 'now').mockReturnValue(100)
  const stick = new WompStick(hand as any, controls as any, finish)
  const remote = new Stick(scene)
  const tick = () => stick.tick(1 / 72)
  const preview = scene.getTextureByName('womp') as BABYLON.RenderTargetTexture
  const pole = scene.getMeshByName('womp-pole')!
  const grip = scene.getMeshByName('womp-grip')!
  let yaw = 0
  preview.onBeforeRenderObservable.add(() => {
    yaw = avatar.orientation.y
    expect(pole.isEnabled()).toBe(stick.selfie)
    expect(grip.isEnabled()).toBe(stick.selfie)
    expect(stick.head.isEnabled()).toBe(false)
  })
  const read = vi.spyOn(preview, 'readPixels').mockResolvedValue(new Uint8Array(4))
  vi.spyOn(BABYLON.Tools, 'DumpDataAsync').mockResolvedValue('data:image/jpeg;base64,AA==')
  try {
    tick()
    expect(stick.head.isEnabled()).toBe(true)
    expect(preview.activeCamera!.getForwardRay().direction.z).toBeLessThan(0)
    expect(scene.activeCamera).toBe(head)
    remote.place(stick.pose, pos)
    remote.head.computeWorldMatrix(true)
    expect(remote.head.absolutePosition.equalsWithEpsilon(stick.head.absolutePosition)).toBe(true)
    expect(remote.root.getChildMeshes().some((m) => m.name === 'womp-preview')).toBe(false)
    hand.pointer.rotation.set(-0.3, 0.45, 0.25)
    hand.pointer.computeWorldMatrix(true)
    const left = new BABYLON.TransformNode('left', scene)
    left.position.set(16.5, 2.25, -23)
    now.mockReturnValue(200)
    stick.tick(1 / 72, { pointer: left } as any)
    expect(stick.pose.slice(7)).toEqual([-0.5, 0.25, 0])
    const camera = preview.activeCamera!
    const offset = camera.position.subtract(pos)
    expect(yaw).toBeCloseTo(Math.atan2(offset.x, offset.z))
    expect(avatar.orientation.y).toBe(Math.PI / 2)
    const forward = hand.pointer.getDirection(BABYLON.Axis.Z)
    expect(BABYLON.Vector3.Dot(camera.getForwardRay().direction, forward)).toBeCloseTo(-1)
    expect(BABYLON.Vector3.Dot(camera.getDirection(BABYLON.Axis.Y), hand.pointer.getDirection(BABYLON.Axis.Y))).toBeCloseTo(1)
    remote.place(stick.pose, pos)
    remote.head.computeWorldMatrix(true)
    expect(remote.head.absolutePosition.equalsWithEpsilon(stick.head.absolutePosition)).toBe(true)
    now.mockReturnValue(300)
    stick.selfie = false
    stick.shutter(3000)
    stick.shutter()
    now.mockReturnValue(3299)
    tick()
    expect(BABYLON.Vector3.Dot(camera.getForwardRay().direction, forward)).toBeCloseTo(1)
    expect(yaw).toBe(Math.PI / 2)
    expect(stick.pose).toHaveLength(7)
    expect(read).not.toHaveBeenCalled()
    now.mockReturnValue(3300)
    tick()
    tick()
    await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce())
    expect(read).toHaveBeenCalledOnce()
    expect(preview.getSize().width).toBe(1024)
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ coords: '17E,23S', parcel: { id: 123 }, metadata: { camera: 'womp' } }))
    expect(avatar.hide.mock.calls.length).toBe(avatar.show.mock.calls.length)
    stick.dispose()
    expect(scene.getTextureByName('womp')).toBeNull()
  } finally {
    engine.dispose()
  }
})

it('hops between busy public parcels with the stick out and leaves the sticker out of the photo', async () => {
  const engine = new BABYLON.NullEngine()
  try {
    const scene = new BABYLON.Scene(engine)
    scene.activeCamera = new BABYLON.FreeCamera('head', BABYLON.Vector3.Zero(), scene)
    const pointer = new BABYLON.TransformNode('right', scene)
    const left = { pointer: new BABYLON.TransformNode('left', scene) }
    const hand = { pointer, getWorldPointerRayToRef: (ray: BABYLON.Ray) => ray.direction.set(0, 0, 1) }
    const now = vi.spyOn(performance, 'now').mockReturnValue(100)
    const parcels = [1, 2, 3, 4].map((id) => ({ id, visible: id !== 4, x1: id * 10, x2: id * 10 + 4, z1: 0, z2: 6, y1: 3, y2: 12 }))
    vi.spyOn(world, 'parcelIndex').mockResolvedValue({ parcels } as any)
    await loadIndex(true)
    vi.spyOn(pool, 'runGrid').mockImplementation((run) => run({ wompSpot } as any))
    const counts = vi.spyOn(mp, 'fetchFromMPServer').mockResolvedValue({ activeParcels: { 1: 9, 2: 1, 3: 4, 4: 20, 99: 50 } })
    const grid = { openWorldReady: true, currentParcel: () => current }
    let current = parcels[0]
    const persona = { position: BABYLON.Vector3.Zero(), teleport: vi.fn() }
    const finish = vi.fn()
    const stick = new WompStick(hand as any, { grid, persona } as any, finish)
    const visited = new Set<number>()
    const tick = () => stick.tick(1 / 72, left as any)
    tick()
    const sticker = scene.getMeshByName('womp-hop')!
    expect(sticker.parent).toBe(left.pointer)
    const preview = scene.getTextureByName('womp') as BABYLON.RenderTargetTexture
    sticker.infiniteDistance = true
    expect(preview.getCustomRenderList!(0, null, 0)).not.toContain(sticker)
    await Promise.all([stick.hop(visited), stick.hop(visited)])
    expect(counts).toHaveBeenCalledOnce()
    expect(persona.teleport.mock.calls[0][0].position.asArray()).toEqual([32, 5.5, 3])
    current = parcels[2]
    now.mockReturnValue(3100)
    await stick.hop(visited)
    expect(persona.teleport.mock.calls[1][0].position.x).toBe(22)
    expect(stick.selfie).toBe(true)
    expect(finish).not.toHaveBeenCalled()
    now.mockReturnValue(6100)
    counts.mockResolvedValueOnce({ activeParcels: { 3: 1 } })
    await stick.hop(visited)
    expect(tick()).toContain('No other busy spots')
    now.mockReturnValue(9100)
    const pending = stick.hop(visited)
    stick.dispose()
    await pending
    expect(sticker.isDisposed()).toBe(true)
    expect(persona.teleport).toHaveBeenCalledTimes(2)
  } finally {
    engine.dispose()
  }
})

it('poses both arms on a rotated avatar, limits reach and releases back to animation', () => {
  const engine = new BABYLON.NullEngine()
  try {
    const scene = new BABYLON.Scene(engine)
    const root = new BABYLON.TransformNode('body', scene)
    root.position.set(4, 1.6, 10)
    root.rotation.y = Math.PI / 2
    root.scaling.x = -1
    const skeleton = new BABYLON.Skeleton('avatar', 'avatar', scene)
    const joint = (name: string, parent: BABYLON.TransformNode, x: number, y: number) => {
      const node = new BABYLON.TransformNode(name, scene)
      node.parent = parent
      node.position.set(x, y, 0)
      node.rotationQuaternion = BABYLON.Quaternion.Identity()
      new BABYLON.Bone(name, skeleton).linkTransformNode(node)
      return node
    }
    const arm = (side: string, x: number) => {
      const upper = joint(side + 'arm', root, x, -0.2)
      const lower = joint(side + 'forearm', upper, 0, -0.3)
      return joint(side + 'hand', lower, 0, -0.3)
    }
    const right = arm('right', -0.2)
    const left = arm('left', 0.2)
    const avatar = { skeleton, orientation: root.rotation } as any
    const stick = new Stick(scene)
    const pose = [0.35, 0, -0.2, 1.5, 0, -0.2, 0.2, 0.1, 0.3, 0.2]
    const hand = (node: BABYLON.TransformNode) => {
      node.computeWorldMatrix(true)
      return node.absolutePosition.subtract(root.position)
    }
    const rest = hand(right)
    stick.poseArms(avatar, pose, root.position)
    expect(hand(right).equalsWithEpsilon(BABYLON.Vector3.FromArray(pose), 0.0001)).toBe(true)
    expect(hand(left).equalsWithEpsilon(BABYLON.Vector3.FromArray(pose, 7), 0.0001)).toBe(true)
    scene.onAfterRenderObservable.notifyObservers(scene)
    expect(hand(right).equalsWithEpsilon(rest)).toBe(true)
    pose[1] = 1.7
    stick.poseArms(avatar, pose, root.position)
    expect(BABYLON.Vector3.Distance(hand(right), new BABYLON.Vector3(0, -0.2, -0.2))).toBeCloseTo(0.6)
    stick.root.dispose(false, true)
    expect(hand(right).equalsWithEpsilon(rest)).toBe(true)
  } finally {
    engine.dispose()
  }
})
