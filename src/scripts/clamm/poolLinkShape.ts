import {
  precisionForTickType,
  TICK_TYPES,
  tickGridBoundaryAbove,
  tickGridBoundaryBelow,
  type TickType
} from 'biatec-concentrated-liquidity-amm'

/** Whether [low, high] is exactly one bin of the given width's canonical grid. */
const isOneBin = (low: number, high: number, tickType: TickType): boolean => {
  const precision = precisionForTickType(tickType)
  const same = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9
  // low starts the bin containing it, and that bin ends at high
  return (
    same(tickGridBoundaryBelow(low, precision), low) &&
    same(tickGridBoundaryAbove(low, precision), high)
  )
}

/**
 * The Add Liquidity shape a link to an EXISTING pool opens in (#110):
 * - 'wall' for a single-price pool;
 * - 'focused' on the width in which the pool is exactly ONE bin (the bin shapes then fund
 *   exactly it, and the user can extend the range to nearby bins);
 * - 'single' otherwise - a legacy pool off every grid (536-2140), a pool spanning several bins
 *   (1000-5000 on wide), or a `tickType` the pool is not one bin of: a bin shape would fund
 *   OTHER pools (the bins inside / around it), never the linked one.
 * `tickType`: an explicit width (the link's ?tick=); else every width is tried.
 */
export const poolLinkShape = (
  low: number,
  high: number,
  tickType?: TickType
): { shape: 'wall' | 'single' } | { shape: 'focused'; tickType: TickType } => {
  // A wall is one positive finite price; NaN / inverted / zero bounds are no wall.
  if (low === high && Number.isFinite(low) && low > 0) return { shape: 'wall' }
  if (!(high > low) || !Number.isFinite(low) || !Number.isFinite(high)) return { shape: 'single' }
  const candidates: readonly TickType[] = tickType ? [tickType] : TICK_TYPES
  const width = candidates.find((type) => isOneBin(low, high, type))
  return width ? { shape: 'focused', tickType: width } : { shape: 'single' }
}
