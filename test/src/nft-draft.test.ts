import { expect, it, vi } from 'vitest'

vi.mock('../../src/features/feature', () => ({ Feature2D: class {}, TransparencyMode: { Ignore: 'Ignore' } }))
vi.mock('../../web/src/components/editor', () => ({}))
vi.mock('../../web/src/state', () => ({ likedArt: { value: {} } }))
vi.mock('../../src/tools/gizmos', () => ({}))
vi.mock('../../src/ui/features', () => ({ FeatureEditor: class {} }))
vi.mock('../../src/ui/gui/opensea-asset-helper', () => ({ default: class {} }))
vi.mock('../../src/ui/html-ui/nft-view', () => ({ default: vi.fn() }))
vi.mock('../../src/utils/helpers', () => ({}))
vi.mock('../../src/utils/proxy', () => ({}))
vi.mock('../../src/features/image', () => ({}))
vi.mock('../../src/textures/textures', () => ({ fetchTexture: vi.fn() }))

import NftImage from '../../src/features/nft-image'
import { fetchTexture } from '../../src/textures/textures'

it('upgrades a tiny draft to 1024px artwork when editing in VR', async () => {
  const nft = new (NftImage as any)()
  const url = 'https://example.com/art.png'
  const texture = {} as BABYLON.Texture
  vi.mocked(fetchTexture).mockResolvedValue(texture)
  Object.assign(nft, {
    scene: { activeCamera: Object.create(BABYLON.WebXRCamera.prototype) },
    description: { draft: 'A'.repeat(64), stretch: true },
    url: 'https://opensea.io/assets/ethereum/0x123/1',
    parcel: { canEdit: true, summary: {} },
    abortController: new AbortController(),
    generateDraft: vi.fn(),
    loadURL: async () => url,
    renderImage: vi.fn(),
  })
  await nft.generateNFT()
  expect(fetchTexture).toHaveBeenCalledWith(nft.scene, url, nft.abortController.signal, expect.objectContaining({ size: 1024, stretch: true }))
  expect(nft.renderImage).toHaveBeenCalledWith(texture)
})

it.each([
  ['legacy WebP', 'UklGR' + 'A'.repeat(819), true],
  ['RGB', 'A'.repeat(64), false],
] as const)('%s draft does not block artwork unless renderable', async (_name, draft, loads) => {
  const nft = new (NftImage as any)()
  Object.assign(nft, {
    description: { draft },
    url: 'https://opensea.io/assets/ethereum/0x123/1',
    uuid: 'art',
    parcel: { id: 4724, summary: { nfts: { art: 'https://example.com/art.png' } } },
    abortController: new AbortController(),
    generateDraft: vi.fn(),
    paintTexture: vi.fn(),
  })
  await nft.generateNFT()
  expect(nft.paintTexture).toHaveBeenCalledTimes(loads ? 1 : 0)
  if (loads) expect(nft.paintTexture).toHaveBeenCalledWith('https://example.com/art.png')
})
