import { expect, test } from 'vitest'
import ParcelBudget from '../src/parcel-budget'

test('a sixth MegaVox loads without relaxing the ride limit', () => {
  const budget = new ParcelBudget({ id: 6053 } as any)
  for (let i = 0; i < 5; i++) {
    expect(budget.consume({ type: 'megavox' })).toBe(true)
    expect(budget.consume({ type: 'ride' })).toBe(true)
  }
  expect(budget.consume({ type: 'megavox' })).toBe(true)
  expect(budget.consume({ type: 'ride' })).toBe(false)
  expect(budget.remaining('megavox')).toBe(Infinity)
})
