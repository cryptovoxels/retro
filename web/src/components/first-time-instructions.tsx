import { useEffect, useState } from 'preact/hooks'
import { isMobile } from '../../../common/helpers/detector'
import { app, AppEvent } from '../state'

const STORAGE_KEY = 'controls-hint-seen'
const MOVEMENT_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD'])

function hintSeen(): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function markHintSeen() {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, '1')
  } catch {}
}

let dismissed = hintSeen()

export function FirstTimeInstructions({ floor }: { floor?: boolean }) {
  const [show, setShow] = useState(!dismissed)
  const [walked, setWalked] = useState(false)
  const [looked, setLooked] = useState(false)

  useEffect(() => {
    if (!show) return

    const dismiss = () => {
      if (dismissed) return
      dismissed = true
      markHintSeen()
      setShow(false)
    }

    const onKey = (e: KeyboardEvent) => {
      if (MOVEMENT_KEYS.has(e.code)) dismiss()
    }

    const onTouch = () => dismiss()

    if (floor) {
      const drag = (e: PointerEvent) => {
        if (!e.buttons || (e.target as Element).id !== 'renderCanvas') return
        if (e.clientX < window.innerWidth / 2) setWalked(true)
        else setLooked(true)
      }
      if (walked && looked) dismiss()
      window.addEventListener('pointermove', drag, true)
      return () => window.removeEventListener('pointermove', drag, true)
    }

    app.on(AppEvent.CanvasEngaged, dismiss)
    window.addEventListener('keydown', onKey)
    if (isMobile()) {
      document.addEventListener('touchstart', onTouch, { capture: true, passive: true })
    }
    return () => {
      app.removeListener(AppEvent.CanvasEngaged, dismiss)
      window.removeEventListener('keydown', onKey)
      if (isMobile()) {
        document.removeEventListener('touchstart', onTouch, { capture: true })
      }
    }
  }, [show, floor, walked, looked])

  if (!show) return null
  if (floor)
    return (
      <div class="floor-hints">
        {!walked && (
          <span>
            <svg width="16" height="16" aria-hidden="true">
              <path d="M8 14V2m-5 5 5-5 5 5" />
            </svg>
            Drag up to walk
          </span>
        )}
        {!looked && (
          <span class="look">
            <svg width="16" height="16" aria-hidden="true">
              <path d="M2 8h12m-4-4 4 4-4 4M6 4 2 8l4 4" />
            </svg>
            Drag to look
          </span>
        )}
      </div>
    )

  return (
    <dialog open class="first-time">
      {isMobile() ? 'Drag on the left to walk. Drag on the right to look around.' : 'Click to look around, Arrow keys to walk, Press space to jump'}
    </dialog>
  )
}
