import { packSamples } from './samples-pack' with { type: 'macro' }

/** アプリに同梱しているサンプルと機能ガイド。並びはパス順 */
export const SAMPLES = packSamples()
