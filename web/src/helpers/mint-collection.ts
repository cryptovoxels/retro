import { ethers } from 'ethers'
import { MetaMaskInpageProvider } from '@metamask/providers'
import FACTORY_ABI from '../../../common/contracts/collections-factory.json'
import COLLECTIBLE_ABI from '../../../common/contracts/collectibles-v2.json'
import { changeNetwork } from '../auth/login-helper'
import { fetchOptions } from '../utils'

import { collectionChains, maxEditions, validEditions } from '../../../common/helpers/chain-helpers'
import { app } from '../state'

async function walletSigner(chainid: number) {
  const chain = collectionChains[chainid]
  if (!chain) throw new Error('Unsupported collection network')
  if (!window.ethereum) throw new Error('no window.ethereum - open MetaMask')
  const provider = window.ethereum as MetaMaskInpageProvider
  if (Number(provider.chainId) !== chainid) {
    const switched = await changeNetwork(provider, chainid)
    if (!switched.success) throw new Error(switched.error || `Switch to ${chain.name}`)
  }
  const browser = new ethers.BrowserProvider(window.ethereum as any)
  if (Number((await browser.getNetwork()).chainId) !== chainid) throw new Error(`Switch to ${chain.name}`)
  const signer = await browser.getSigner()
  if (signer.address.toLowerCase() !== app.wallet?.toLowerCase()) throw new Error('Switch MetaMask to your signed-in wallet')
  return signer
}

export function pendingTx(url: string) {
  try {
    return localStorage.getItem(url)
  } catch {
    return null
  }
}

async function confirm(url: string, chainid: number, progress: ((status: string) => void) | undefined, send: () => Promise<ethers.ContractTransactionResponse>) {
  let hash = pendingTx(url)
  if (!hash) {
    // Check storage before asking the wallet. A reload must not send another transaction.
    localStorage.setItem(url, '')
    progress?.('Waiting for your wallet...')
    const tx = await send()
    hash = tx.hash
    localStorage.setItem(url, hash)
    progress?.(`Waiting for ${collectionChains[chainid].name} confirmation...`)
    try {
      await tx.wait()
    } catch (e: any) {
      if (e.code === 'TRANSACTION_REPLACED' && !e.cancelled) {
        hash = e.replacement.hash
        localStorage.setItem(url, hash!)
      } else if (e.cancelled || e.receipt?.status === 0) {
        localStorage.removeItem(url)
        throw e
      }
    }
  }

  progress?.('Syncing with Voxels...')
  const r = await fetch(url, fetchOptions(undefined, JSON.stringify({ tx: hash }))).then((x) => x.json())
  if (r.success || r.reverted) localStorage.removeItem(url)
  if (!r.success) throw new Error(r.message || 'Could not sync transaction')
  return r
}

export function deployCollection({ id, name, chainid }: { id: number; name: string; chainid: number }, progress?: (status: string) => void) {
  return confirm(`/api/collections/${id}/deployed`, chainid, progress, async () => {
    const signer = await walletSigner(chainid)
    const factory = new ethers.Contract(collectionChains[chainid].factory, FACTORY_ABI.abi, signer)
    return factory.launchCollection(id, name)
  })
}

export function mintWearable({ address, chainid }: { address: string; chainid: number }, id: string, quantity: number, progress?: (status: string) => void) {
  return confirm(`/api/wearables/${id}/minted`, chainid, progress, async () => {
    if (!validEditions(quantity)) throw new Error(`Enter a whole number from 1 to ${maxEditions.toLocaleString()}`)
    const signer = await walletSigner(chainid)
    const contract = new ethers.Contract(address, COLLECTIBLE_ABI.abi, signer)
    return contract.mint(signer.address, quantity, '0x')
  })
}
