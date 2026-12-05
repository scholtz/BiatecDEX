export interface IAsset {
  assetId: number
  name: string
  symbol: string
  code: string
  decimals: number
  isCurrency: boolean
  isAsa: boolean
  isArc200: boolean
  quotes: number[]
  network: string
  precision: number
  /** Set on a live-registered asset whose decimals were not known (stored as 0); the
   *  next registration that knows them replaces the entry (AssetsService.ensureCustomAssets). */
  decimalsUnknown?: boolean
  /** Other codes a route may use for this asset on its network (e.g. 'USDC' for mainnet USD). */
  aliases?: string[]
}
