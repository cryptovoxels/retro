import { isMobile } from '../../../common/helpers/detector'
import { signal } from '@preact/signals'
import { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { route } from 'preact-router'
import { Animations } from '../../avatar-animations'
import { currentOrNearestParcel } from '../../store'
import { lazy, Suspense } from 'preact/compat'
import { exitPointerLock } from '../../../common/helpers/ui-helpers'
import Icon from '../../../web/src/components/icons/interact'
import cachedFetch from '../../../web/src/helpers/cached-fetch'
import { Womp, WompLightbox } from '../../../web/src/tiles/womp-tile'
import { DancePane } from './dance-pane'
import { EmotePane } from './emote-pane'
import { CostumePane } from './costume-pane'
import { app } from '../../../web/src/state'

type Pane = 'dance' | 'emote' | 'costumes' | 'menu'
const pane = signal<Pane | null>(null)
const Radar = lazy(() => import('../../../web/src/components/radar'))

export function togglePopout(name: Pane) {
  if (name === 'costumes' && !app.signedIn) return
  exitPointerLock()
  pane.value = pane.value === name ? null : name
}

function DanceActions({ children }: { children: ComponentChildren }) {
  const persona = window.connector?.persona
  const [move, setMove] = useState(persona?.emote)
  const active = move != null
  const waving = move === Animations.Wave
  useEffect(() => {
    if (!persona) return
    const observer = persona.onAnimationChanged.add(() => setMove(persona.emote))
    return () => {
      persona.onAnimationChanged.remove(observer)
    }
  }, [persona])
  useEffect(() => {
    if (!persona || !waving) return
    const stop = () => {
      if (persona.emote === Animations.Wave) persona.playEmote(null)
    }
    // The third swing finishes and the hand comes down at 3.4s.
    const timer = window.setTimeout(stop, isMobile() ? 3500 : 2000)
    return () => {
      clearTimeout(timer)
      stop()
    }
  }, [waving, persona])
  useEffect(() => {
    if (!active || !isMobile()) return
    const controls = window.connector?.controls
    if (!controls?.enterThirdPerson()) return
    return () => {
      // The normal camera toggle levels the view. Keep looking where the player aimed.
      const pitch = controls.camera.rotation.x
      controls.enterFirstPerson()
      controls.camera.rotation.x = pitch
    }
  }, [active, persona])
  const wave = () => {
    if (!waving) persona?.playEmote(Animations.Wave)
  }
  return (
    <div class="dance-actions" data-dancing={active && !waving}>
      {children}
      <button
        type="button"
        class="wave"
        aria-label="Wave"
        aria-pressed={waving}
        onClick={wave}
        onPointerUp={(e) => {
          // A second thumb gets no click while the first is walking.
          if (!e.isPrimary && e.pointerType === 'touch' && e.currentTarget.contains(document.elementFromPoint(e.clientX, e.clientY))) wave()
        }}
      >
        <Icon name="wave" />
        {waving ? 'Waving' : 'Wave'}
      </button>
    </div>
  )
}

function WorldMenu({ children }: { children: ComponentChildren }) {
  const parcel = currentOrNearestParcel.value
  const [people, setPeople] = useState(false)
  const [womps, setWomps] = useState<Womp[]>([])
  const [photo, setPhoto] = useState<number | null>(null)
  const closePhoto = (visit: boolean) => {
    if (visit) pane.value = null
    else setPhoto(null)
  }
  useEffect(() => {
    cachedFetch('/api/womps.json')
      .then((r) => r.json())
      .then((r) => setWomps(r.womps?.filter((w: Womp) => w.image_url) || []))
      .catch(() => {})
  }, [])
  return (
    <section>
      <div class="world-heading">
        <img src="/images/Voxels_logo_128.png" width="20" height="20" alt="" />
        <div>
          <strong>{parcel?.name || parcel?.address || 'Voxels'}</strong>
          <small>{window.connector?.controls.getCoords()}</small>
        </div>
        {!app.signedIn && (
          <button type="button" onClick={() => window.ui?.setPane('login')}>
            Sign in
          </button>
        )}
      </div>
      <div class="world-links">
        <button type="button" aria-expanded={people} onClick={() => setPeople(!people)}>
          <Icon name="people" />
          People
        </button>
        <button type="button" onClick={() => route('/chat')}>
          <Icon name="chat" />
          Chat history
        </button>
        <button type="button" onClick={() => route('/map')}>
          <Icon name="map" />
          Map
        </button>
        {children}
      </div>
      {people && (
        <Suspense fallback="Loading people...">
          <Radar />
        </Suspense>
      )}
      {!!womps.length && (
        <>
          <strong>latest womps</strong>
          <div class="womp-grid">
            {womps.map((w, i) => (
              <button key={w.id} type="button" onClick={() => setPhoto(i)}>
                <img loading="lazy" src={w.image_url} alt={w.content || w.parcel_name || w.space_name || 'Womp'} />
              </button>
            ))}
          </div>
          {photo !== null && <WompLightbox womps={womps} start={photo} swipe onClose={closePhoto} />}
        </>
      )}
    </section>
  )
}

export function InteractPopout({ tools, insert, children }: { tools?: ComponentChildren; insert?: (emoji: string) => void; children?: ComponentChildren }) {
  const dialog = useRef<HTMLDivElement>(null)
  const dance = useRef<HTMLButtonElement>(null)
  const emote = useRef<HTMLButtonElement>(null)
  const costumes = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLButtonElement>(null)
  const active = pane.value
  const close = () => {
    pane.value = null
    if (!tools) (active === 'dance' ? dance : active === 'emote' ? emote : costumes).current?.focus()
  }

  useEffect(() => {
    if (!active) return
    const dismiss = (e: PointerEvent) => {
      const target = e.target as Node
      if (!dialog.current?.contains(target) && !dance.current?.contains(target) && !emote.current?.contains(target) && !costumes.current?.contains(target) && !menu.current?.contains(target)) pane.value = null
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || dialog.current?.querySelector('dialog[open]')) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [active])

  useEffect(
    () => () => {
      pane.value = null
    },
    [],
  )
  const danceButton = (
    <button ref={dance} type="button" title="dance [G]" aria-expanded={active === 'dance'} aria-controls="interact-popout" class={active === 'dance' ? 'selected' : ''} onClick={() => togglePopout('dance')}>
      <Icon name="dance" />
      {tools && 'Dance'}
    </button>
  )
  const emoteButton = (
    <button
      ref={emote}
      type="button"
      title="emote [T]"
      aria-label="Emote"
      aria-expanded={active === 'emote'}
      aria-controls="interact-popout"
      class={active === 'emote' ? 'selected' : ''}
      onMouseDown={(e) => insert && e.preventDefault()}
      onClick={() => togglePopout('emote')}
    >
      <Icon name="emote" />
    </button>
  )
  return (
    <>
      {tools ? (
        <>
          <button type="button" ref={menu} class="world-menu" aria-label="Voxels menu" aria-expanded={active === 'menu'} aria-controls="interact-popout" onClick={() => togglePopout('menu')}>
            <img src="/images/Voxels_logo_128.png" width="20" height="20" alt="" />
            <svg width="10" height="8" viewBox="0 0 10 8" aria-hidden="true">
              <path d="m1 2 4 4 4-4" fill="none" stroke="currentColor" />
            </svg>
          </button>
          <div class="chat-actions">
            {emoteButton}
            {children}
          </div>
          <DanceActions>{danceButton}</DanceActions>
        </>
      ) : (
        <>
          {danceButton}
          {emoteButton}
        </>
      )}
      {!isMobile() && (
        <button ref={costumes} type="button" title={'costumes'} aria-expanded={active === 'costumes'} aria-controls="interact-popout" class={active === 'costumes' ? 'selected' : ''} onClick={() => togglePopout('costumes')}>
          <Icon name="costumes" />
        </button>
      )}
      {active && (
        <div
          ref={dialog}
          id="interact-popout"
          class="interact-popout"
          data-pane={active}
          role="dialog"
          aria-label={{ dance: 'Dance', emote: 'Emote', costumes: 'Costumes', menu: 'Voxels menu' }[active]}
          onMouseDown={(e) => insert && e.preventDefault()}
          onClick={(e) => {
            if (tools && (e.target as Element).closest('.emote li, a, .world-heading button, .world-links button:not([aria-expanded])')) close()
          }}
        >
          <button type="button" class="popout-close" aria-label="Close popout" onClick={close}>
            x
          </button>
          {active === 'menu' ? (
            <WorldMenu>{tools}</WorldMenu>
          ) : active === 'dance' ? (
            <DancePane />
          ) : active === 'emote' ? (
            <EmotePane insert={insert} />
          ) : (
            <CostumePane
              onEdit={() => {
                pane.value = null
              }}
            />
          )}
        </div>
      )}
    </>
  )
}
