import { afterEach, expect, it, vi } from 'vitest'
import { uploadMedia } from '../common/helpers/upload-media'
import { postWomp, WompType } from '../src/ui/take-womp'
import { decode, encode, MessageType, type UpdateAvatarMessage, type WorldStateMessage } from '../common/messages'
import WompStick from '../src/controls/womp-stick'
import Stick from '../src/controls/utils/stick'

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
    for (const stick of [[0.5, -0.25, 0, 0.5, 0.25, 2], undefined]) {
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
    pointer: head,
    getWorldPointerRayToRef(ray: BABYLON.Ray) {
      ray.origin.set(17.25, 1.5, -22.75)
      ray.direction.set(0, 0, 1)
    },
  }
  const avatar = { show: vi.fn(), hide: vi.fn() }
  const controls = { persona: { position: pos, avatar }, grid: { currentOrNearestParcel: () => ({ id: 123 }) }, getCoords: () => '17E,23S' }
  const finish = vi.fn()
  const now = vi.spyOn(performance, 'now').mockReturnValue(100)
  const stick = new WompStick(hand as any, controls as any, finish)
  const remote = new Stick(scene)
  const tick = () => stick.tick(head as any, 1 / 72)
  const preview = scene.getTextureByName('womp') as BABYLON.RenderTargetTexture
  const read = vi.spyOn(preview, 'readPixels').mockResolvedValue(new Uint8Array(4))
  vi.spyOn(BABYLON.Tools, 'DumpDataAsync').mockResolvedValue('data:image/jpeg;base64,AA==')
  try {
    tick()
    expect(preview.activeCamera!.getForwardRay().direction.z).toBeLessThan(0)
    expect(scene.activeCamera).toBe(head)
    remote.place(stick.pose, pos)
    remote.head.computeWorldMatrix(true)
    expect(remote.head.absolutePosition.equalsWithEpsilon(stick.head.absolutePosition)).toBe(true)
    expect(remote.root.getChildMeshes().some((m) => m.name === 'womp-preview')).toBe(false)
    stick.selfie = false
    stick.shutter(3000)
    stick.shutter()
    now.mockReturnValue(3099)
    tick()
    expect(preview.activeCamera!.getForwardRay().direction.z).toBeGreaterThan(0)
    expect(read).not.toHaveBeenCalled()
    now.mockReturnValue(3100)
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
