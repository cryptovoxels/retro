import { formatEther, parseEther } from 'ethers'
import cachedFetch from './helpers/cached-fetch'
import { useEffect, useState } from 'preact/hooks'
import { route } from 'preact-router'
import type { Listing, Look } from '../../common/looks'
import { app } from './state'
import AvatarCanvas from './costumer/avatar-canvas'
import { clearCostumes, wearCostume } from './costumer/utils'
import { buy, cancel, looks, pol, quote, receipt, receiptKey, sign } from './helpers/look-sale'

const layout = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 23rem), 1fr))', gap: '1rem', alignItems: 'start' }
async function spot() {
  try {
    const r = await cachedFetch('https://api.coinbase.com/v2/prices/POL-USD/spot', {}, 60)
    const { data } = await r.json()
    if (data?.base === 'POL' && data.currency === 'USD' && Number(data.amount) > 0) return Number(data.amount)
  } catch {}
  return 0
}

function useRate() {
  const [rate, update] = useState<number>()
  useEffect(() => {
    void spot().then(update)
  }, [])
  return [rate, update] as const
}

const dollars = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
function equivalent(value: string, rate?: number) {
  return rate ? ' (about ' + dollars(Number(formatEther(value)) * rate) + ')' : ''
}

type Summary = { hash: string; name: string; label: string; pieces: number; price: string }
type Detail = { listing: Listing; owned: number; remaining: number; closed: boolean }

export function LookLinks({ query = '', title = 'Shop looks' }: { query?: string; title?: string }) {
  const [rate] = useRate()
  const [rows, set] = useState<Summary[]>()
  const [offset, page] = useState(0)
  const [error, fail] = useState(false)
  useEffect(() => {
    let active = true
    set(undefined)
    fail(false)
    looks('?offset=' + offset + '&' + query)
      .then((d) => {
        if (active) set(d.looks)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [query, offset])
  if (query && !rows?.length) return null
  return (
    <>
      <h2>{title}</h2>
      {!rows ? (
        <p>{error ? 'Could not load looks.' : 'Loading looks...'}</p>
      ) : !rows.length ? (
        <p>No looks for sale here yet.</p>
      ) : (
        rows.map((r) => (
          <p key={r.hash}>
            <a href={'/shop/looks/' + r.hash}>{r.name}</a> - {r.label} / {r.pieces} pieces / {pol(r.price)}
            {equivalent(r.price, rate)} per set
          </p>
        ))
      )}
      {offset > 0 && <button onClick={() => page(offset - 50)}>Previous</button>}
      {rows?.length === 50 && <button onClick={() => page(offset + 50)}>More looks</button>}
    </>
  )
}

function Pieces({ look }: { look: Look }) {
  return (
    <>
      <h1>{look.costume.name}</h1>
      <a href={'/collections/' + look.collection}>{look.label}</a>
      <p>{look.items.length} wearables per set, fitted for you</p>
      <details>
        <summary>Included in each set</summary>
        {look.items.map((item) => (
          <p key={item.wid}>
            #{item.tokenId} {item.name}
          </p>
        ))}
      </details>
    </>
  )
}

function useAction() {
  const [status, set] = useState('')
  const [error, fail] = useState('')
  async function run(text: string, fn: () => Promise<void>) {
    if (status) return
    set(text)
    fail('')
    try {
      await fn()
    } catch (e: any) {
      fail(e.code === 'ACTION_REJECTED' ? 'Wallet request declined.' : e.shortMessage || e.message || 'Please retry.')
    } finally {
      set('')
    }
  }
  return { run, set, busy: !!status, message: status ? <p role="status">{status}</p> : error ? <p role="alert">{error}</p> : null }
}

export function SellLook({ id }: { id: string }) {
  const [draft, load] = useState<{ look: Look; sets: number }>()
  const [rate, update] = useRate()
  const [usd, setUsd] = useState('')
  const [amount, price] = useState('')
  const valid = /^\d+(\.\d{1,18})?$/.test(amount) && amount.length <= 42 && Number(amount) > 0
  const [quantity, count] = useState(1)
  const [days, duration] = useState(30)
  const [review, reviewing] = useState(false)
  const [signed, hold] = useState<Listing>()
  const [conflict, existingOrder] = useState('')
  async function checkStock() {
    existingOrder('')
    return looks('/draft/' + id).catch(async (e) => {
      if (e.response?.status === 409) {
        const data = await e.response.json()
        existingOrder(data.hash)
        throw Error(data.message)
      }
      if (e.message.endsWith('400')) throw Error('Use at least two different minted pieces from one Polygon collection you own. Check the costume fit and name.')
      if (e.message.endsWith('401')) throw Error('Sign in with the wallet that owns this costume.')
      throw Error('Could not check your sets. Try again.')
    })
  }
  const { run, set, busy, message } = useAction()
  const refresh = () =>
    run('Checking your sets...', async () => {
      const { looks: existing } = await looks('?costume=' + id)
      if (existing.length) {
        route('/shop/looks/' + existing[0].hash, true)
        return
      }
      load(await checkStock())
      count(1)
    })
  useEffect(() => {
    void refresh()
  }, [])
  const max = draft?.sets || 0
  const ready = valid && Number.isSafeInteger(quantity) && quantity > 0 && quantity <= max
  const units = quantity === 1 ? 'set' : 'sets'
  const kept = max - quantity
  const total = ready ? parseEther(amount) * BigInt(quantity) : BigInt(0)
  const publish = () =>
    run('Checking Polygon...', async () => {
      if (!draft || !ready) return
      if (!signed && usd) {
        const current = await spot()
        if (!current) throw Error('Could not refresh the USD price. Try again or enter POL.')
        if (current !== rate) {
          update(current)
          price((Number(usd) / current).toFixed(6))
          reviewing(false)
          throw Error('The POL price changed. Review the new amount before listing.')
        }
      }
      if (!signed) {
        const current = await checkStock()
        if (current.sets !== max || JSON.stringify(current.look) !== JSON.stringify(draft.look)) {
          load(current)
          reviewing(false)
          throw Error('Your look or available sets changed. Review the updated listing before signing.')
        }
      }
      const listing = signed || (await sign(draft.look, amount, quantity, days, max - quantity, set))
      hold(listing)
      const { start, end, signature, counter, price: fixed, quantity: sets } = listing
      set('Publishing the signed listing...')
      const data = await looks('', { id: Number(id), start, end, signature, counter, price: fixed, quantity: sets }).catch((e) => {
        if (e.hash) existingOrder(e.hash)
        throw e
      })
      route('/shop/looks/' + data.hash, true)
    })
  return (
    <section style={layout}>
      <article>
        <a href={'/costumer/' + id}>Back to costume</a>
        {draft && <AvatarCanvas costume={draft.look.costume} wallet="" />}
      </article>
      <aside>
        {draft && (
          <>
            <Pieces look={draft.look} />
            {!review ? (
              <>
                <p>
                  {max} complete {max === 1 ? 'set' : 'sets'} in your wallet
                </p>
                <fieldset style={{ minWidth: 0 }} disabled={busy || !max}>
                  <strong>Price for one complete set</strong>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div class="f">
                      <label>
                        POL (fixed)
                        <input
                          style={{ width: '100%', minWidth: 0 }}
                          type="text"
                          inputMode="decimal"
                          placeholder="0.00"
                          value={amount}
                          onInput={(e) => {
                            price(e.currentTarget.value.trim())
                            setUsd('')
                          }}
                        />
                      </label>
                    </div>
                    <div class="f">
                      <label>
                        USD (estimate)
                        <input
                          style={{ width: '100%', minWidth: 0 }}
                          type="text"
                          inputMode="decimal"
                          disabled={!rate}
                          placeholder="0.00"
                          value={usd || (valid && rate ? (Number(amount) * rate).toFixed(2) : '')}
                          onInput={(e) => {
                            const value = e.currentTarget.value.trim()
                            setUsd(value)
                            price(rate && /^\d+(\.\d{0,2})?$/.test(value) ? (Number(value) / rate).toFixed(6) : '')
                          }}
                        />
                      </label>
                    </div>
                  </div>
                  <small>{rate ? 'Enter either price. The POL amount stays fixed as USD changes.' : rate === 0 ? 'USD estimate unavailable. Enter POL.' : 'Checking USD price...'}</small>
                  {!!(amount || usd) && !valid && <p role="alert">{usd ? 'Enter a positive USD price with up to two decimals.' : 'Enter a positive POL price with up to 18 decimals.'}</p>}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div class="f">
                      <label>
                        Sets to sell <input type="number" min="1" max={max} value={Number.isFinite(quantity) ? quantity : ''} onInput={(e) => count(e.currentTarget.valueAsNumber)} />
                      </label>
                    </div>
                    <div class="f">
                      <label>
                        Duration{' '}
                        <select value={days} onChange={(e) => duration(Number(e.currentTarget.value))}>
                          {[7, 30, 90].map((n) => (
                            <option value={n}>{n} days</option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </div>
                </fieldset>
                {!max ? (
                  <p role="alert">You need at least one of each wearable to sell this set.</p>
                ) : Number.isInteger(quantity) && quantity > 0 && quantity <= max ? (
                  <p aria-live="polite">
                    You keep {kept} {kept === 1 ? 'set' : 'sets'} if all sell.
                  </p>
                ) : (
                  <p role="alert">Enter a whole number from 1 to {max}.</p>
                )}
                <button class="primary" disabled={busy || !ready} onClick={() => reviewing(true)}>
                  Review listing
                </button>
              </>
            ) : (
              <>
                <h2>Review listing</h2>
                <p>
                  {quantity} {units} for {days} days / You keep {kept} {kept === 1 ? 'set' : 'sets'} if all sell.
                </p>
                <p>
                  Each buyer pays <strong>{pol(parseEther(amount))}</strong>
                  {equivalent(parseEther(amount).toString(), rate)} per set.
                </p>
                <p>
                  <strong>
                    You receive {pol(total)}
                    {equivalent(total.toString(), rate)} if all sell.
                  </strong>{' '}
                  No Voxels fee.
                </p>
                <p>
                  Your wallet shows the total for all {quantity} {units}. Only the POL price is fixed.
                </p>
                <p>If asked, approving Seaport lets it transfer any item in this collection until you revoke access. Polygon charges for approvals and cancellations.</p>
                <p>Changing your costume won't cancel the sale.</p>
                <button class="primary" disabled={busy || !ready} onClick={publish}>
                  {signed ? 'Retry publishing' : 'List ' + quantity + ' ' + units}
                </button>{' '}
                {!signed && (
                  <button disabled={busy} onClick={() => reviewing(false)}>
                    Edit listing
                  </button>
                )}
              </>
            )}
            {signed && !busy && (
              <button
                onClick={() =>
                  run('Cancelling on Polygon...', async () => {
                    await cancel(signed)
                    hold(undefined)
                  })
                }
              >
                Cancel unpublished order on Polygon (network fee)
              </button>
            )}
          </>
        )}
        {message}
        {conflict && (
          <p>
            <a href={'/shop/looks/' + conflict} target="_blank" rel="noopener noreferrer">
              View existing listing
            </a>
          </p>
        )}
        {!busy && !draft && <button onClick={refresh}>Retry</button>}
      </aside>
    </section>
  )
}

export function Checkout({ hash }: { hash: string }) {
  const [rate] = useRate()
  const [detail, show] = useState<Detail>()
  const [review, confirm] = useState<{ fee: bigint; owned: number }>()
  const [saved, save] = useState<Look['costume']>()
  const { run, set, busy, message } = useAction()
  const key = receiptKey(hash)
  const sync = async () => {
    const state = await looks('/' + hash + (app.wallet ? '?wallet=' + app.wallet : ''))
    show(state)
    if (localStorage.getItem(key) && state.owned === state.listing.items.length) {
      await finish(false)
    }
    return state
  }
  useEffect(() => {
    void run('Checking availability...', sync)
  }, [])
  if (!detail)
    return (
      <section>
        <article>
          {message}
          {!busy && <button onClick={() => run('Checking availability...', sync)}>Retry</button>}
        </article>
      </section>
    )
  const { listing: l, owned, remaining, closed } = detail
  const seller = l.seller.toLowerCase() === app.wallet?.toLowerCase()
  const pending = localStorage.getItem(key)
  async function finish(wear: boolean) {
    const costume = saved || (await looks('/' + hash + '/save', {})).costume
    if (!saved) {
      await clearCostumes()
      save(costume)
      localStorage.removeItem(key)
      localStorage.removeItem(key + '-nonce')
    }
    if (wear) {
      await wearCostume(costume)
      route('/costumer/' + costume.id)
    }
  }
  const checkout = () =>
    run('Checking wallet...', async () => {
      if (pending && (await sync()).owned === l.items.length) return
      if (!pending) {
        if (!review) {
          confirm(await quote(l))
          return
        }
        set('Confirm the purchase in your wallet.')
        await buy(l, review.owned)
        confirm(undefined)
      }
      set('Waiting for Polygon...')
      await receipt(hash)
      set('Syncing wearables...')
      if ((await sync()).owned !== l.items.length) throw Error('Waiting for your pieces. Retry sync without buying again.')
    })
  return (
    <section style={layout}>
      <article>
        <a href="/shop/looks">All looks</a>
        <AvatarCanvas wallet="" costume={l.costume} />
      </article>
      <aside>
        <Pieces look={l} />
        <p>
          {pol(l.price)}
          {equivalent(l.price, rate)} per set / {remaining} available
        </p>
        <p>
          Seller{' '}
          <a href={'/avatar/' + l.seller}>
            {l.seller.slice(0, 6)}...{l.seller.slice(-4)}
          </a>{' '}
          / Ends {new Date(l.end * 1000).toLocaleDateString()}
        </p>
        {seller ? (
          <>
            {closed ? (
              <p>Listing ended.</p>
            ) : (
              <button
                disabled={busy}
                onClick={() =>
                  run('Confirm cancellation in your wallet...', async () => {
                    await cancel(l)
                    if (!(await sync()).closed) throw Error('Waiting for Polygon. Reload to check cancellation.')
                  })
                }
              >
                Cancel listing on Polygon (network fee)
              </button>
            )}{' '}
            <a href={'/costumer/' + l.costume.id}>My costume</a>
          </>
        ) : !app.signedIn ? (
          <a href={'/account?redirect=' + encodeURIComponent('/shop/looks/' + l.hash)}>Sign in to buy or wear</a>
        ) : owned === l.items.length ? (
          <>
            <p>{saved ? 'Saved to your costumes.' : 'You own every piece.'} Your other outfits stay saved.</p>
            <button class="primary" disabled={busy} onClick={() => run('Wearing look...', () => finish(true))}>
              Wear now
            </button>{' '}
            {saved ? (
              <a href={'/costumer/' + saved.id}>View saved costume</a>
            ) : (
              <button disabled={busy} onClick={() => run('Saving look...', () => finish(false))}>
                Save for later
              </button>
            )}
          </>
        ) : pending ? (
          <>
            <a href={'https://polygonscan.com/tx/' + pending} target="_blank" rel="noopener noreferrer">
              Check transaction
            </a>{' '}
            <button disabled={busy} onClick={checkout}>
              Retry sync
            </button>
          </>
        ) : remaining > 0 ? (
          <>
            {(review?.owned ?? owned) > 0 && <p>You own {review?.owned ?? owned} of these pieces. This purchase includes duplicates.</p>}
            {review && (
              <p>
                One complete set for {pol(l.price)}
                {equivalent(l.price, rate)} plus estimated Polygon fees of {pol(review.fee)}. No Voxels fee. Check the final total in your wallet.
              </p>
            )}
            <button class="primary" disabled={busy} onClick={checkout}>
              {review ? 'Confirm in wallet' : 'Buy the look'}
            </button>{' '}
            {review && (
              <button disabled={busy} onClick={() => confirm(undefined)}>
                Back
              </button>
            )}
          </>
        ) : (
          <p>This set is unavailable.</p>
        )}
        {message}
      </aside>
    </section>
  )
}
