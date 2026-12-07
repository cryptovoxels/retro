import { hasPointerLock, isFastviewBlocking } from '../../common/helpers/ui-helpers'
import type DesktopControls from './desktop/controls'

export class InteractionHint {
  constructor(
    private controls: DesktopControls,
    private scene: BABYLON.Scene,
  ) {
    document.addEventListener('keydown', this.key, true)
  }

  private key = (e: KeyboardEvent) => {
    if (e.code !== 'KeyE' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable=true]')) return
    if (!hasPointerLock() || window.ui?.activeTool || isFastviewBlocking()) return
    e.preventDefault()
    e.stopImmediatePropagation()
    this.controls.lockedLeftClick(this.controls.pickAtReticule())
  }

  dispose() {
    document.removeEventListener('keydown', this.key, true)
  }
}
