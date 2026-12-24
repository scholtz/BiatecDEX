import type { Gradient } from 'whatamesh'

/** The parts of whatamesh's Gradient its type declarations leave out. */
interface GradientColors {
  /** RGB triplets, referenced by the shader uniforms; undefined until the canvas is initialized. */
  sectionColors?: number[][]
  /** Replaces `sectionColors` with the canvas' current `--gradient-color-*` values. */
  initGradientColors(): void
}

/**
 * whatamesh reads its colors once, so a theme switch would keep the other theme's gradient. The
 * uniforms hold references to the color triplets and are uploaded every frame: writing the new
 * colors into those triplets recolors the running gradient without another WebGL context.
 */
export const refreshAmbientGradient = (gradient: Gradient): void => {
  // Not part of the published types (see GradientColors), hence the cast.
  const internals = gradient as Gradient & GradientColors
  const live = internals.sectionColors
  if (!live) return // not initialized yet: it will read the current colors itself
  internals.initGradientColors()
  const next = internals.sectionColors ?? []
  live.forEach((color, i) => next[i]?.forEach((channel, c) => (color[c] = channel)))
  internals.sectionColors = live
}
