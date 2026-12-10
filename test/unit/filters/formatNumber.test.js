import { describe, expect, it } from 'vitest'
import { formatNumber } from '../../../src/filters/filters.js'

describe('formatNumber', () => {
  it.each([
    [0, '0'],
    [999, '999'],
    [10000, '10,000'],
    [1234567, '1,234,567'],
    ['10000', '10,000']
  ])('formats %s as %s', (value, expected) => {
    expect(formatNumber(value)).toBe(expected)
  })

  it.each([undefined, null, '', 'abc'])('returns %s unchanged', (value) => {
    expect(formatNumber(value)).toBe(value)
  })
})
