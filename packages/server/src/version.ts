import { packVersion } from './version-pack' with { type: 'macro' }

/** このサーバーの版 (`v1.2.3` の形)。分からなければ空 */
export const VERSION = packVersion()
