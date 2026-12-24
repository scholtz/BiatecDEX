import { describe, expect, it } from 'vitest'
import { dexPrimary, dexSurface } from '../biatecDex'

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('Biatec DEX preset', () => {
  it.each([
    ['light: button label', '#ffffff', dexPrimary[700]],
    ['light: hovered button label', '#ffffff', dexPrimary[800]],
    ['light: link on a card', dexPrimary[700], dexSurface[0]],
    ['light: link on a selected row', dexPrimary[700], dexPrimary[100]],
    ['light: muted text on a selected row', dexSurface[500], dexPrimary[100]],
    ['light: muted text', dexSurface[500], dexSurface[100]],
    ['dark: button label', dexPrimary[950], dexPrimary[200]],
    ['dark: link on a card', dexPrimary[200], dexSurface[900]],
    ['dark: link on a selected row', dexPrimary[200], dexPrimary[900]],
    ['dark: muted text on a selected row', dexSurface[300], dexPrimary[900]],
    ['dark: muted text', dexSurface[400], dexSurface[800]]
  ])('%s passes WCAG AA', (_name, text, background) => {
    expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5)
  })
})
