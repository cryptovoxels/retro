import { format, TDate } from 'timeago.js'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { avatarName } from '../../../common/messages/avatar-ref'
import { naviportHere } from '../helpers/coords-nav'

export interface Womp {
  id: number
  parcel_id: number | undefined
  space_id: string | undefined
  parcel_name: string
  space_name: string
  parcel_address: string
  content: string
  author: any // AvatarRef
  coords: string
  created_at: string
  updated_at: string
  image_url: string

  // supplied by client
  nearby_count?: number
}

interface TileProps {
  womp: Womp
  className?: string
  onOpen?: () => void
}

// 12 hours -> 12h
export const timeFormat = (t: TDate) => format(t).replace(/ ([a-z])[a-z]+/, '$1')

function place(womp: Womp) {
  return womp.parcel_name || womp.parcel_address || womp.space_name || 'The Void'
}

export function WompGrid({ womps, className, rich }: { womps: Womp[]; className: string; rich?: boolean }) {
  const [index, setIndex] = useState<number | null>(null)
  return (
    <>
      <div class={className}>
        {womps.map((womp, i) => (
          <WompTile key={womp.id} className={rich ? '-medium' : ''} womp={womp} onOpen={() => setIndex(i)} />
        ))}
      </div>
      {index !== null && womps[index] && <WompLightbox womps={womps} start={index} onClose={() => setIndex(null)} />}
    </>
  )
}

export function Visit({ womp, label = 'Visit location' }: { womp: Womp; label?: string }) {
  if (!womp.coords) return null
  return (
    <button
      onClick={(e) => {
        e.currentTarget.closest('dialog')?.close('visit')
        void naviportHere(womp.coords, womp.space_id)
      }}
    >
      {label}
    </button>
  )
}

export function WompLightbox({ womps, start, onClose, swipe }: { womps: Womp[]; start: number; onClose: (visit: boolean) => void; swipe?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const reel = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState(start)
  const womp = womps[index] || womps[start]
  const step = (dir: number) => {
    const next = (index + dir + womps.length) % womps.length
    const el = reel.current
    if (el) el.scrollLeft = next * el.clientWidth
    setIndex(next)
  }
  useLayoutEffect(() => {
    dialog.current?.showModal()
    if (swipe) step(0)
  }, [])

  return (
    <dialog
      ref={dialog}
      class="womp-lightbox"
      aria-label="Womp viewer"
      onClose={(e) => onClose(e.currentTarget.returnValue === 'visit')}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          step(e.key === 'ArrowLeft' ? -1 : 1)
        }
      }}
    >
      <button class="close" aria-label={swipe ? 'Back to grid' : 'Close'} onClick={() => dialog.current?.close()}>
        {swipe ? 'Grid' : <>&times;</>}
      </button>
      <div class="photo">
        {swipe ? (
          <div
            class="womp-reel"
            ref={reel}
            onClick={() => dialog.current?.classList.toggle('clean')}
            onScroll={({ currentTarget: el }) => {
              const next = Math.round(el.scrollLeft / el.clientWidth)
              if (womps[next]) setIndex(next)
            }}
          >
            {womps.map((w) => (
              <img key={w.id} src={w.image_url} loading="lazy" alt={w.content || place(w)} />
            ))}
          </div>
        ) : (
          <img key={womp.id} src={womp.image_url} alt={womp.content || place(womp)} />
        )}
        {!swipe &&
          womps.length > 1 &&
          [-1, 1].map((dir) => (
            <button key={dir} aria-label={dir < 0 ? 'Previous womp' : 'Next womp'} onClick={() => step(dir)}>
              <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                <path d={dir < 0 ? 'M16 3L7 12l9 9' : 'M8 3l9 9-9 9'} stroke="currentColor" stroke-width="2" fill="none" />
              </svg>
            </button>
          ))}
      </div>
      <div class="caption">
        <div aria-live="polite">
          {womp.content && <div>{womp.content}</div>}
          <a href={`/womps/${womp.id}`}>{place(womp)}</a> &middot; {avatarName(womp.author)}
          {!swipe && womp.created_at && <> &middot; {new Date(womp.created_at).toLocaleDateString()}</>}
          {!swipe && womps.length > 1 && (
            <>
              {' '}
              &middot; {index + 1} / {womps.length}
            </>
          )}
        </div>
        {swipe && (
          <span>
            {index + 1} / {womps.length}
          </span>
        )}
        <Visit womp={womp} label={swipe ? 'Visit' : undefined} />
      </div>
    </dialog>
  )
}

export function WompTile(props: TileProps) {
  const nearbyCount = props.womp.nearby_count
  const rich = /\b-medium\b/.test(props.className || '')

  const location = place(props.womp)
  const author = avatarName(props.womp.author) || 'anon'
  const when = props.womp.created_at ? timeFormat(props.womp.created_at) : ''
  const caption = props.womp.content ? (props.womp.content.length > 80 ? props.womp.content.slice(0, 76) + '...' : props.womp.content) : ''

  return (
    <div class={`tile womp ${props.className || ''}`.trim()}>
      <a
        href={`/womps/${props.womp.id}`}
        onClick={(e) => {
          if (!props.onOpen || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          e.stopPropagation()
          props.onOpen()
        }}
      >
        <div class="thumb">
          <img loading="lazy" src={props.womp.image_url} />
        </div>
        {rich ? (
          <div class="womp-meta">
            <p class="womp-where" title={location}>
              {location}
            </p>
            <p class="womp-who">
              {author}
              {when ? ` · ${when}` : ''}
              {nearbyCount ? ` · ${nearbyCount} nearby` : ''}
            </p>
            {caption ? <p class="womp-caption">{caption}</p> : null}
          </div>
        ) : (
          <p title={location}>{location}</p>
        )}
      </a>
    </div>
  )
}
