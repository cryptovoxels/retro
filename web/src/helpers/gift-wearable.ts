import { ethers } from 'ethers'
import { Ethereum, Polygon } from '../../../common/helpers/chain-helpers'
import { changeNetwork } from '../auth/login-helper'
import { app } from '../state'

export const giftChains: Record<number, string> = { [Ethereum]: 'Ethereum', [Polygon]: 'Polygon' }

const abi = ['function balanceOf(address,uint256) view returns (uint256)', 'function safeTransferFrom(address,address,uint256,uint256,bytes)']

export async function giftWearable(item: { chain_id: number; collection_address: string; token_id: number }, to: string) {
  const { chain_id, collection_address, token_id } = item
  const provider = window.ethereum
  if (!provider) throw new Error('Connect your wallet to send a gift.')
  if (!giftChains[chain_id]) throw new Error('Unsupported network.')
  if (Number(provider.chainId) !== chain_id) {
    const switched = await changeNetwork(provider, chain_id)
    if (!switched.success) throw new Error(switched.error || `Switch to ${giftChains[chain_id]}`)
  }
  const browser = new ethers.BrowserProvider(provider as any)
  if (Number((await browser.getNetwork()).chainId) !== chain_id) throw new Error(`Switch to ${giftChains[chain_id]}`)
  const signer = await browser.getSigner()
  if (signer.address.toLowerCase() !== app.wallet?.toLowerCase()) throw new Error('Switch to your signed-in wallet.')
  const contract = new ethers.Contract(collection_address, abi, signer)
  const balance = await contract.balanceOf(signer.address, token_id)
  if (balance < 1) throw new Error('You have no copies left.')
  const tx = await contract.safeTransferFrom(signer.address, to, token_id, 1, '0x')
  await tx.wait()
  return Number(balance) - 1
}
