import { useLayoutEffect, useRef } from 'preact/hooks'
import { broadcastDockEl } from '../../src/store'

// Keep the same controls and preview through setup, live and canvas focus.
export function ShowboxBroadcastPane() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = broadcastDockEl.el
    const mount = ref.current
    if (!el || !mount || el.parentElement === mount) return
    mount.appendChild(el)
    if (mount.parentElement) mount.parentElement.scrollTop = 0
    // moving a playing <video> through the DOM pauses it in some browsers - nudge the previews back
    el.querySelectorAll('video').forEach((v) => v.play().catch(() => {}))
  }, [])
  return <div id="showbox-broadcast-mount" class="showbox-broadcast-mount" ref={ref} />
}
