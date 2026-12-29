import { ethers } from 'ethers'
import log from './logger'
import { countOwnedTokens_ERC721Contract, erc20Contract, ethAlchemy, getBalanceOfToken_ERC1155Contract, getOwnerOfToken_ERC721Contract, getTypeOfContract, getContract, polygonAlchemy, TokenAddress } from './utils'
import { tokensToEnter } from '../../common/messages/parcel'
import { SUPPORTED_CHAINS } from '../../common/helpers/chain-helpers'

/**
 *  Get the balance of a user given the chain (the main token of that chain)
 * eg: Amount of matic on matic, amount of Eth on Eth
 * @param wallet the wallet to get the balance of
 * @param chain the ETH (1) or MATIC (137) token
 * @returns
 */
export async function getWalletBalance(
  wallet: string,
  chain = 1,
): Promise<{
  balance: number
}> {
  if (!ethers.isAddress(wallet)) {
    return { balance: 0 }
  }

  const alchemy = chain == 1 ? ethAlchemy : polygonAlchemy
  const b = await alchemy.getBalance(wallet)
  const balance = parseFloat((parseInt(b.toString()) / 10 ** 18).toString()) // 18 decimals
  return { balance: balance }
}

/**
 *  Get the balance of a user given the token and the balance.
 * eg. amount of Matic on Ethereum or amount of WETH on matic
 * @param wallet the wallet to get the balance of
 * @param token The token address
 * @returns
 */
export async function getERC20Balance(
  wallet: string,
  token: TokenAddress,
  chain: number,
): Promise<{
  balance: number
}> {
  if (!ethers.isAddress(wallet)) {
    return { balance: 0 }
  }
  const contract = await erc20Contract(token, chain)
  if (!contract) {
    return { balance: 0 }
  }

  let b = 0
  try {
    b = await contract.balanceOf(wallet)
  } catch (e) {
    log.error(`failed getERC20Balance for ${wallet}, ${e}`, e)
  }

  let decimals = 18
  try {
    decimals = await contract.decimals()
  } catch {}

  const balance = parseFloat((parseInt(b.toString()) / 10 ** decimals).toString()) // 18 decimals
  return { balance: balance }
}

/**
 * Get count of parcels a user has
 * @param wallet the wallet to get the balance of
 * @returns
 */
export async function getParcelsCount(wallet: string) {
  if (!ethers.isAddress(wallet)) {
    return { parcels: 0 }
  }
  const contract = await getContract('parcel', SUPPORTED_CHAINS['eth'])
  const balance = await contract.balanceOf(wallet)
  if (!balance) {
    return { parcels: 0 }
  }

  return { parcels: balance.toNumber() }
}

/**
 *  Get a transaction Receipt from a TX
 * @param tx the TX
 * @param chain ETH (1) or MATIC (137)
 * @returns
 */
export async function getTransactionReceipt(tx: string, chain = 1): Promise<any> {
  if (!ethers.isHexString(tx)) {
    return null
  }
  if (chain !== 137) return ethAlchemy.getTransactionReceipt(tx)

  // A throttled provider can keep retrying past the proxy timeout.
  const receipt = await Promise.race([polygonAlchemy.getTransactionReceipt(tx).catch(() => null), new Promise<null>((resolve) => setTimeout(resolve, 4000, null))])
  if (receipt) return receipt

  const [a, b] = await Promise.all(['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'].map((url) => polygonReceipt(url, tx)))
  return a && b && JSON.stringify(a) === JSON.stringify(b) ? a : null
}

async function polygonReceipt(url: string, tx: string) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [tx] }),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) return null
  const { result: r } = await response.json()
  if (!r?.blockHash || r.transactionHash !== tx.toLowerCase() || !['0x0', '0x1'].includes(r.status)) return null
  const logs = r.logs.map(({ address, topics, data }: ethers.Log) => ({ address, topics, data }))
  return { blockHash: r.blockHash, status: Number(r.status), from: r.from, to: r.to, logs }
}

/**
 *
 * @returns
 */
export async function getABIFromContractAddress(address: string, chainId = 1): Promise<any> {
  if (!ethers.isAddress(address)) {
    return null
  }

  let url = `https://api.etherscan.io/api?module=contract&action=getabi&address=${address}&apikey=${process.env.ETHERSCAN_API_KEY}`
  if (chainId == 137) {
    url = `https://api.polygonscan.com/api?module=contract&action=getabi&address=${address}&apikey=${process.env.POLYGONSCAN_API_KEY}`
  }

  let p
  try {
    p = await fetch(url)
  } catch {
    return null
  }

  const r = await p.json()

  if (r?.status != '1') {
    return null
  }
  return JSON.parse(r.result)
}

/**
 * Checks is given address is a contract
 * @param address a string
 * @param chain_id
 */
export async function isAddressAContract(address: string, chain_id: number): Promise<boolean> {
  const alchemy = chain_id == 1 ? ethAlchemy : polygonAlchemy
  let p
  try {
    p = await alchemy.getCode(address)
  } catch (e) {
    return true // safe
  }

  return p !== `0x`
}

export async function userOwnsToken(token: tokensToEnter, user: { wallet: string }) {
  if (!token.type) {
    // we know token.type is going to be undefined here. so we hack the type with `as any`
    try {
      const tokenType = await getTypeOfContract((token as any).address, (token as any).chain)
      ;(token as any).type = tokenType
    } catch {
      return false
    }
  }

  if (token.type == 'erc20') {
    let erc20TokenBalance = { balance: 0 }
    try {
      erc20TokenBalance = await getERC20Balance(user.wallet, token.address as any, token.chain)
    } catch {}
    return !!erc20TokenBalance.balance
  }

  if (token.type == 'erc721') {
    // token is an ERC721 NFT COntract and we don't have a token_id specified (any owned is fine)
    if (!token.tokenId) {
      const r = await countOwnedTokens_ERC721Contract(user.wallet, token.address, token.chain)

      return !!r
    } else {
      // token is an ERC721 NFT COntract and we have a token_id specified
      const r = await getOwnerOfToken_ERC721Contract(token.tokenId, token.address, token.chain)
      return r?.toLowerCase() == user.wallet.toLowerCase()
    }
  } else if (token.type == 'erc1155') {
    if (!token.tokenId) {
      // for erc1155 we have to have a token ID or it won't work.
      return false
    }
    // token is an ERC155 NFT COntract and we have a token_id specified (mandatory)
    const r = await getBalanceOfToken_ERC1155Contract(user.wallet, token.address, token.tokenId, token.chain)

    return !!r
  }
}
