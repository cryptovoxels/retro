import { BrowserProvider, formatEther, parseEther } from 'ethers'
import { availability, collection, domain, exchange, inventory, Listing, Look, orderTypes, purchase, terms, verifyListing } from '../../../common/looks'
import { changeNetwork } from '../auth/login-helper'
import { app } from '../state'
import cachedFetch, { invalidateUrl } from './cached-fetch'
import { fetchParams } from '../costumer/utils'

export async function looks(path: string, body?: object) {
  const url = '/api/looks' + path
  const r = body ? await fetch(url, { ...fetchParams, method: 'POST', body: JSON.stringify(body) }) : await cachedFetch(url + (url.includes('?') ? '&' : ''), { cache: 'reload' })
  const data = await r.json()
  if (!data.success) throw Object.assign(Error(data.message || 'Could not load looks.'), { hash: data.hash })
  if (body) await invalidateUrl('/api/looks*')
  return data
}

export const pol = (value: string | bigint) => formatEther(value).replace(/\.0$/, '') + ' POL'

async function account() {
  const provider = window.ethereum
  if (!provider || !app.wallet) throw Error('Sign in with your Polygon wallet.')
  if (Number(provider.chainId) !== domain.chainId) {
    const change = await changeNetwork(provider, domain.chainId)
    if (!change.success) throw Error(change.error || 'Switch to Polygon.')
  }
  const browser = new BrowserProvider(provider as any, domain.chainId, { cacheTimeout: -1 })
  const signer = await browser.getSigner()
  if (signer.address.toLowerCase() !== app.wallet.toLowerCase()) throw Error('Switch to your signed-in wallet.')
  if (Number((await browser.getNetwork()).chainId) !== 137) throw Error('Switch to Polygon.')
  return signer
}

export async function sign(look: Look, amount: string, quantity: number, days: number, keep: number, status: (s: string) => void) {
  if (!/^\d+(\.\d{1,18})?$/.test(amount) || parseEther(amount) <= 0) throw Error('Enter a positive price in POL.')
  const signer = await account()
  if (signer.address !== look.seller) throw Error('Switch to the collection owner.')
  async function checkStock() {
    const { sets } = await inventory(look, signer.address, signer)
    if (quantity + keep > sets) throw Error('There are fewer complete sets available. Refresh to review.')
  }
  await checkStock()
  const counter = String(await exchange(signer).getCounter(signer.address))
  const block = await signer.provider.getBlock('latest')
  if (!block) throw Error('Could not check Polygon time.')
  const start = Math.min(block.timestamp, Math.floor(Date.now() / 1000)) - 30
  const listing: Listing = { ...look, quantity, start, end: start + days * 86400, price: parseEther(amount).toString(), counter, hash: '', signature: '' }
  const order = terms(listing)
  const token = collection(look, signer)
  if (!(await token.isApprovedForAll(signer.address, domain.verifyingContract))) {
    status('Approve Seaport for this collection in your wallet.')
    const tx = await token.setApprovalForAll(domain.verifyingContract, true)
    status('Waiting for Polygon approval...')
    await tx.wait()
    await checkStock()
  }
  status('Sign the listing in your wallet.')
  listing.signature = await signer.signTypedData(domain, orderTypes, order)
  listing.hash = verifyListing(listing)
  return listing
}

export async function cancel(l: Listing) {
  const signer = await account()
  if (signer.address !== l.seller || verifyListing(l) !== l.hash) throw Error('Check the listing and seller.')
  const tx = await exchange(signer).cancel([terms(l)])
  await tx.wait()
}

export async function quote(l: Listing) {
  const signer = await account()
  const args = purchase(l, signer.address)
  const market = exchange(signer)
  const [{ remaining }, fees, { owned }] = await Promise.all([availability(l, signer), signer.provider.getFeeData(), inventory(l, signer.address, signer)])
  if (!remaining) throw Error('This set is no longer available.')
  if (owned === l.items.length) throw Error('You already own the full look. Refresh to wear it.')
  const gas = await market.fulfillAdvancedOrder.estimateGas(...args)
  const rate = fees.maxFeePerGas ?? fees.gasPrice
  if (!rate) throw Error('Could not estimate the network fee.')
  return { fee: gas * rate, owned }
}

export function receiptKey(hash: string) {
  return 'look-' + app.wallet?.toLowerCase() + '-' + hash
}

export async function buy(l: Listing, owned: number) {
  const key = receiptKey(l.hash)
  if (localStorage.getItem(key)) throw Error('Check your earlier purchase before paying again.')
  const signer = await account()
  const args = purchase(l, signer.address)
  const market = exchange(signer)
  if ((await inventory(l, signer.address, signer)).owned !== owned) throw Error('Your pieces changed. Review the purchase again.')
  await market.fulfillAdvancedOrder.staticCall(...args)
  const tx = await market.fulfillAdvancedOrder(...args)
  localStorage.setItem(key, tx.hash)
  localStorage.setItem(key + '-nonce', String(tx.nonce))
}

export async function receipt(hash: string) {
  const key = receiptKey(hash)
  const tx = localStorage.getItem(key)
  if (!tx) return
  const signer = await account()
  const nonce = localStorage.getItem(key + '-nonce')
  let result = await signer.provider.getTransactionReceipt(tx)
  if (!result && nonce && (await signer.getNonce('finalized')) > Number(nonce)) {
    localStorage.removeItem(key)
    localStorage.removeItem(key + '-nonce')
    throw Error('Polygon finalized another transaction in its place. Reload to check your pieces before buying again.')
  }
  result ??= await signer.provider.waitForTransaction(tx, 1, 45000)
  if (!result) throw Error('Waiting for Polygon. Retry sync.')
  if (!result.status) {
    localStorage.removeItem(key)
    localStorage.removeItem(key + '-nonce')
    throw Error('The purchase failed. Refresh to review the listing.')
  }
}
