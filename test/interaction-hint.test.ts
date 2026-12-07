import { expect, it, vi } from 'vitest'
import { InteractionHint } from '../src/controls/interaction-hint'

vi.mock('../common/helpers/ui-helpers', () => ({ hasPointerLock: () => true, isFastviewBlocking: () => false }))

it('E uses the click handler and only picks on demand', () => {
  const hit = {}
  const controls = { pickAtReticule: vi.fn(() => hit), lockedLeftClick: vi.fn() }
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
