// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { Wallet, parseEther, ZeroAddress } from 'ethers'
import { checkLook, domain, Listing, orderTypes, purchase, terms, verifyListing } from '../common/looks'

async function example(name = 'Saint Satoshi', quantity = 9) {
  const seller = Wallet.createRandom()
  const start = Math.floor(Date.now() / 1000) - 30
  const saint = name === 'Saint Satoshi'
  const bones = ['head', 'spine2', ...(saint ? ['spine2'] : []), 'arm', 'hand', 'upleg', 'leg', 'foot']
  const items = bones.map((bone, i) => ({ name: bone, wid: String(i), tokenId: i + (saint ? 23 : 16) }))
  const attachments = items.flatMap(({ name, wid }) =>
    (name === 'head' || name === 'spine2' ? [''] : ['left', 'right']).map((side) => ({
      wid,
      bone: side + name,
      position: [0, 0.1, 0],
      rotation: [0, 90, 0],
      scaling: [side === 'left' ? -0.4 : 0.4, 0.5, 0.5],
    })),
  )
  const l: Listing = {
    seller: seller.address,
    collection: 1336,
    label: 'CURATOROFCOOL',
    token: '0xf63897449e334f895dF66477087Cc9a59750c491',
    costume: { name, attachments, skin: '', id: 1, default_color: undefined, wallet: undefined },
    items,
    start,
    end: start + 86400,
    quantity,
    price: parseEther('12.125').toString(),
    counter: '0',
    hash: '',
    signature: '',
  }
  l.signature = await seller.signTypedData(domain, orderTypes, terms(l))
  l.hash = verifyListing(l)
  return l
}

describe('costume shop', () => {
  it.each([
    ['Saint Satoshi', 8, 13, 9],
    ['GONE', 7, 12, 1],
  ] as const)('sells a complete %s set for one payment', async (name, pieces, positions, quantity) => {
    const l = await example(name, quantity)
    const buyer = Wallet.createRandom().address
    const [order, , , recipient, tx] = purchase(l, buyer)
    expect(l.costume.attachments).toHaveLength(positions)
    expect(order.parameters.offer).toHaveLength(pieces)
    expect(order.parameters.offer.every((o) => o.itemType === 3 && o.startAmount === quantity && o.endAmount === quantity)).toBe(true)
    expect(order.numerator).toBe(1)
    expect(order.denominator).toBe(quantity)
    expect(order.parameters.consideration).toHaveLength(1)
    expect(order.parameters.consideration[0]).toMatchObject({ recipient: l.seller, token: ZeroAddress, startAmount: (tx.value * BigInt(quantity)).toString() })
    expect(tx.value).toBe(parseEther('12.125'))
    expect(recipient).toEqual(buyer)
    expect(() => purchase(l, l.seller)).toThrow()
  })
  it('rejects altered prices, quantity, recipient, token ids and mirrored fits', async () => {
    const l = await example()
    for (const fields of [{ price: '1' }, { quantity: 10 }, { seller: Wallet.createRandom().address }, { counter: '1' }, { end: l.end + 1 }]) expect(() => verifyListing({ ...l, ...fields })).toThrow()
    const changed = structuredClone(l)
    changed.items[0].tokenId = 99
    expect(() => verifyListing(changed)).toThrow()
    l.costume.attachments!.find((p) => p.bone === 'lefthand')!.scaling[0] = 0.4
    expect(() => verifyListing(l)).toThrow()
  })
  it('rejects incomplete sets, unfitted pieces, zero and fractional quantities', async () => {
    const l = await example()
    for (const quantity of [0, 1.1, -1, Infinity]) expect(() => terms({ ...l, quantity })).toThrow()
    expect(() => terms({ ...l, price: '0' })).toThrow()
    expect(() => checkLook({ ...l, items: l.items.slice(1) })).toThrow()
    const duplicate = structuredClone(l)
    duplicate.items[0].tokenId = duplicate.items[1].tokenId
    expect(() => checkLook(duplicate)).toThrow()
    const parts = l.costume.attachments!
    expect(() => checkLook({ ...l, costume: { ...l.costume, attachments: [...parts, ...parts] } })).toThrow()
    parts[0].position[0] = NaN
    expect(() => checkLook(l)).toThrow()
  })
})
