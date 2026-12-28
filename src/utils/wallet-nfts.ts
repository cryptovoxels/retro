import type { OpenSeaNFTV2Extended } from '../../common/messages/api-opensea'
import cachedFetch from '../../web/src/helpers/cached-fetch'

export async function walletNfts(reload = false): Promise<OpenSeaNFTV2Extended[] | null> {
  const wallet = window.user?.wallet
  if (!wallet) return null
  const url = `${process.env.API}/externals/opensea/nfts.json`
  const result = await cachedFetch(url, { credentials: 'include', cache: reload ? 'reload' : 'default' }, 300)
    .then((r) => r.json())
    .catch(() => null)
  if (!result?.success || wallet !== window.user?.wallet) return null
  const nfts: OpenSeaNFTV2Extended[] = result.nfts
  if (nfts.length && nfts[0].owner.toLowerCase() !== wallet.toLowerCase()) return reload ? null : walletNfts(true)
  return nfts.filter((nft) => nft.image_url && nft.permalink)
}
