import {
  precisionForTickType,
  suggestTickTypeForRange,
  tickGridBoundaryBelow,
  type TickType
} from 'biatec-concentrated-liquidity-amm'

/**
 * The Add Liquidity shape a link to an EXISTING pool opens in (#110):
 * - 'wall' for a single-price pool;
 * - 'focused' on a width whose grid has the pool's bounds as boundaries (the pool is one of
 *   that width's bins, so the bin shapes fund exactly it and the user can extend the range);
 * - 'single' otherwise (a legacy pool such as 536-2140, or a `tickType` the pool is not on):
 *   a bin shape would place the range on that grid's bins and fund OTHER pools.
 * `tickType`: an explicit width (the link's ?tick=); else the widest width that fits.
 */
export const poolLinkShape = (
  low: number,
  high: number,
  tickType?: TickType
): { shape: 'wall' | 'single' } | { shape: 'focused'; tickType: TickType } => {
  if (!(high > low)) return { shape: 'wall' }
  const width = tickType ?? suggestTickTypeForRange(low, high)
  if (!width) return { shape: 'single' }
  const precision = precisionForTickType(width)
  const onGrid = (value: number, boundary: number) =>
    Math.abs(boundary - value) <= Math.abs(value) * 1e-9
  // A value is a boundary when the bin containing it starts there.
  const poolOnGrid =
    onGrid(low, tickGridBoundaryBelow(low, precision)) &&
    onGrid(high, tickGridBoundaryBelow(high, precision))
  return poolOnGrid ? { shape: 'focused', tickType: width } : { shape: 'single' }
}
