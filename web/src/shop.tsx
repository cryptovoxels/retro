import { useEffect, useState } from 'preact/hooks'
import { app, AppEvent } from './state'
import ForSale from './for-sale'

import { Checkout, LookLinks, SellLook } from './looks'

export default function Shop({ path, hash, sell }: { path?: string; hash?: string; sell?: string }) {
  const [wallet, set] = useState(app.wallet)
  useEffect(() => {
    const refresh = () => set(app.wallet)
    app.on(AppEvent.Login, refresh)
    app.on(AppEvent.Logout, refresh)
    refresh()
    return () => {
      app.off(AppEvent.Login, refresh)
      app.off(AppEvent.Logout, refresh)
    }
  }, [])
  if (sell) return <SellLook key={sell + wallet} id={sell} />
  if (hash) return <Checkout key={hash + wallet} hash={hash} />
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
