import { describe, expect, it } from 'vitest'
import type { Gradient } from 'whatamesh'
import { refreshAmbientGradient } from '../ambientGradient'

const fake = (sectionColors: number[][] | undefined, next: number[][]) => {
  const gradient = {
    sectionColors,
    initGradientColors() {
      this.sectionColors = next
    }
  }
  return gradient as typeof gradient & Gradient
}

describe('refreshAmbientGradient', () => {
  it('writes the new colors into the triplets the shader uniforms reference', () => {
    const uniform = [0, 0, 0]
    const gradient = fake([uniform], [[0.1, 0.2, 0.3]])
    refreshAmbientGradient(gradient)
    expect(uniform).toEqual([0.1, 0.2, 0.3])
    expect(gradient.sectionColors?.[0]).toBe(uniform)
  })

  it('does nothing before the gradient is initialized', () => {
    const gradient = fake(undefined, [[1, 1, 1]])
    refreshAmbientGradient(gradient)
    expect(gradient.sectionColors).toBeUndefined()
  })
})
