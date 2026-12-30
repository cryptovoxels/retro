import { expect, it, vi } from 'vitest'
import { InteractionHint } from '../src/controls/interaction-hint'

vi.mock('../common/helpers/ui-helpers', () => ({ hasPointerLock: () => true, isFastviewBlocking: () => false }))

it('E enters the targeted ride and exits without picking again', () => {
  const ride = {}
  const controls = { vehicleFeature: null as any, pickAtReticule: vi.fn(() => ride), rideAt: (hit: any) => hit, enterVehicle: vi.fn(), stopVehicle: vi.fn() }
  const hint = new InteractionHint(controls as any, {} as any)
  try {
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }))
    expect(controls.enterVehicle).toHaveBeenCalledWith(ride)
    controls.vehicleFeature = ride
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }))
    expect(controls.stopVehicle).toHaveBeenCalledOnce()
    expect(controls.pickAtReticule).toHaveBeenCalledOnce()
  } finally {
    hint.dispose()
  }
})

it('E uses the click handler and only picks on demand', () => {
  const hit = {}
  const controls = { pickAtReticule: vi.fn(() => hit), rideAt: () => undefined, lockedLeftClick: vi.fn() }
  const hint = new InteractionHint(controls as any, {} as any)
  try {
    expect(controls.pickAtReticule).not.toHaveBeenCalled()
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }))
    expect(controls.pickAtReticule).toHaveBeenCalledTimes(1)
    expect(controls.lockedLeftClick).toHaveBeenCalledWith(hit)
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', repeat: true }))
    expect(controls.pickAtReticule).toHaveBeenCalledTimes(1)
  } finally {
    hint.dispose()
  }
})
