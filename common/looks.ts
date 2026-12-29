import { Contract, ContractRunner, getAddress, id, TypedDataEncoder, verifyTypedData, ZeroAddress, ZeroHash } from 'ethers'
import { CROSS_CHAIN_SEAPORT_V1_6_ADDRESS, EIP_712_ORDER_TYPE } from '@opensea/seaport-js/lib/constants'
import { SeaportABI } from '@opensea/seaport-js/lib/abi/Seaport'
import { BoneNames, Costume, costumeLimit } from './messages/costumes'

export type Look = {
  costume: Costume
  seller: string
  collection: number
  label: string
  token: string
  items: { wid: string; name: string; tokenId: number }[]
}

export type Listing = Look & {
  price: string
  quantity: number
  start: number
  end: number
  counter: string
  signature: string
  hash: string
}

export const domain = { name: 'Seaport', version: '1.6', chainId: 137, verifyingContract: CROSS_CHAIN_SEAPORT_V1_6_ADDRESS }
export const orderTypes = EIP_712_ORDER_TYPE
export const exchange = (runner: ContractRunner) => new Contract(domain.verifyingContract, SeaportABI, runner)
export const collection = (look: Look, runner: ContractRunner) =>
  new Contract(look.token, ['function balanceOfBatch(address[],uint256[]) view returns (uint256[])', 'function isApprovedForAll(address,address) view returns (bool)', 'function setApprovalForAll(address,bool)'], runner)

export function checkLook({ costume, items }: Look) {
  const parts = costume.attachments ?? []
  if (!costume.name?.trim() || !parts.length || parts.length > costumeLimit) throw Error('Name the costume and add up to 20 placements.')
  if (new Set(items.map((i) => i.tokenId)).size !== items.length || new Set(parts.map((p) => p.wid)).size !== items.length || items.length < 2) throw Error('Use at least two different minted pieces from one Polygon collection.')
  for (const p of parts) {
    if (!items.some((i) => i.wid === p.wid) || !BoneNames.includes(p.bone as any)) throw Error('Check every piece and its attachment point.')
    for (const [vector, limit] of [
      [p.position, 2.5],
      [p.scaling, 8],
      [p.rotation, 3600],
    ] as const) {
      if (!Array.isArray(vector) || vector.length !== 3 || !vector.every((n) => Number.isFinite(n) && Math.abs(n) <= limit)) throw Error('Check the fit of every piece before listing.')
    }
  }
}

// Build both sides from the same terms. Never fulfill an arbitrary order supplied by a listing.
export function terms(l: Listing) {
  checkLook(l)
  const { seller, price, quantity, start, end, counter, costume } = l
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000 || typeof price !== 'string' || !/^[1-9]\d{0,60}$/.test(price)) throw Error('Choose a positive price and a whole number of sets.')
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start || end - start > 90 * 86400 || typeof counter !== 'string' || !/^\d{1,78}$/.test(counter)) throw Error('Invalid listing duration or counter.')
  const amount = (BigInt(price) * BigInt(quantity)).toString()
  // Bind the exact saved fit to the signed order, independent of JSONB key order.
  const salt = id(JSON.stringify([costume.id, costume.name, costume.skin, costume.default_color, costume.attachments!.map((p) => [p.wid, p.bone, p.position, p.rotation, p.scaling]), l.items.map((i) => i.wid)]))
  return {
    offerer: getAddress(seller),
    zone: ZeroAddress,
    zoneHash: ZeroHash,
    conduitKey: ZeroHash,
    salt,
    counter,
    startTime: start,
    endTime: end,
    orderType: quantity === 1 ? 0 : 1,
    offer: l.items.map((i) => ({ itemType: 3, token: getAddress(l.token), identifierOrCriteria: i.tokenId, startAmount: quantity, endAmount: quantity })),
    consideration: [{ itemType: 0, token: ZeroAddress, identifierOrCriteria: 0, startAmount: amount, endAmount: amount, recipient: getAddress(seller) }],
  }
}

export function verifyListing(l: Listing) {
  const order = terms(l)
  if (verifyTypedData(domain, orderTypes, order, l.signature) !== order.offerer) throw Error('Listing signature does not match this look.')
  return TypedDataEncoder.hashStruct('OrderComponents', orderTypes, order)
}

export function purchase(l: Listing, buyer: string) {
  if (verifyListing(l) !== l.hash || getAddress(buyer) === getAddress(l.seller)) throw Error('Check the seller and listing.')
  return [{ parameters: { ...terms(l), totalOriginalConsiderationItems: 1 }, signature: l.signature, numerator: 1, denominator: l.quantity, extraData: '0x' }, [], ZeroHash, getAddress(buyer), { value: BigInt(l.price) }] as const
}

export async function inventory(look: Look, wallet: string, runner: ContractRunner) {
  const amounts: bigint[] = await collection(look, runner).balanceOfBatch(
    look.items.map(() => wallet),
    look.items.map((i) => i.tokenId),
  )
  if (amounts.length !== look.items.length) throw Error('Could not check all pieces.')
  return { sets: Math.min(1000000, ...amounts.map(Number)), owned: amounts.filter((n) => n > 0).length }
}

export async function availability(l: Listing, runner: ContractRunner) {
  const market = exchange(runner)
  const [status, counter, approved, stock] = await Promise.all([market.getOrderStatus(l.hash), market.getCounter(l.seller), collection(l, runner).isApprovedForAll(l.seller, domain.verifyingContract), inventory(l, l.seller, runner)])
  const [, cancelled, filled, size] = status
  const sold = size ? Number((BigInt(l.quantity) * filled) / size) : 0
  const closed = cancelled || counter.toString() !== l.counter || sold >= l.quantity || l.end <= Date.now() / 1000
  return { closed, remaining: closed || !approved || l.start > Date.now() / 1000 ? 0 : Math.min(stock.sets, l.quantity - sold) }
}
