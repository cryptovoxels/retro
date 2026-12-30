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
    if (window.ui?.activeTool || isFastviewBlocking()) return
    const locked = hasPointerLock()
    const driving = this.controls.vehicleFeature
    const pick = driving ? null : locked ? this.controls.pickAtReticule() : this.controls.hoverPick(false)
    const ride = this.controls.rideAt(pick)
    if (!driving && !ride && !locked) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (driving) this.controls.stopVehicle()
    else if (ride) this.controls.enterVehicle(ride)
    else this.controls.lockedLeftClick(pick)
  }

  dispose() {
    document.removeEventListener('keydown', this.key, true)
  }
}
