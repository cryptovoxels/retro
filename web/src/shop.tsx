import ForSale from './for-sale'

import { Checkout, LookLinks, SellLook } from './looks'

export default function Shop({ path, hash, sell }: { path?: string; hash?: string; sell?: string }) {
  if (sell) return <SellLook key={sell} id={sell} />
  if (hash) return <Checkout key={hash} hash={hash} />
  if (path === '/shop/looks')
    return (
      <section>
        <article>
          <a href="/shop">Shop parcels</a>
          <LookLinks />
        </article>
      </section>
    )
  return <ForSale />
}
