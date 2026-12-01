/** LoRa PHY tables: SNR demodulation floors, receiver sensitivity, Time-on-Air. Pure functions. */
import type { BandwidthKHz, CodingRate, SpreadingFactor } from './types';

export const SPREADING_FACTORS: SpreadingFactor[] = [7, 8, 9, 10, 11, 12];
export const BANDWIDTHS: BandwidthKHz[] = [125, 250, 500];
export const CODING_RATES: CodingRate[] = [1, 2, 3, 4];

/** Required demodulator SNR per SF (Semtech SX126x/SX130x datasheets), dB. */
export const SNR_FLOOR_DB: Record<SpreadingFactor, number> = {
  7: -7.5,
  8: -10,
  9: -12.5,
  10: -15,
  11: -17.5,
  12: -20,
};

export function isSpreadingFactor(v: number): v is SpreadingFactor {
  return Number.isInteger(v) && v >= 7 && v <= 12;
}
export function isBandwidth(v: number): v is BandwidthKHz {
  return v === 125 || v === 250 || v === 500;
}

/** Thermal noise floor N = −174 + 10·log10(BW_Hz) + NF  [dBm] */
export function noiseFloorDbm(bwKHz: BandwidthKHz, noiseFigureDb: number): number {
  return -174 + 10 * Math.log10(bwKHz * 1000) + noiseFigureDb;
}

/** Sensitivity S = N + SNR_min(SF)  [dBm] */
export function sensitivityDbm(sf: SpreadingFactor, bwKHz: BandwidthKHz, noiseFigureDb: number): number {
  if (!isSpreadingFactor(sf)) throw new RangeError(`SF must be 7–12, got ${sf}`);
  if (!isBandwidth(bwKHz)) throw new RangeError(`BW must be 125/250/500 kHz, got ${bwKHz}`);
  return noiseFloorDbm(bwKHz, noiseFigureDb) + SNR_FLOOR_DB[sf];
}

export interface ToAParams {
  sf: SpreadingFactor;
  bwKHz: BandwidthKHz;
  codingRate: CodingRate;
  payloadBytes: number;
  preambleSymbols?: number;
  explicitHeader?: boolean;
  crc?: boolean;
  /** Low data-rate optimisation; auto = on when Tsym ≥ 16 ms. */
  lowDataRateOptimize?: boolean | 'auto';
}

export interface ToAResult {
  symbolTimeMs: number;
  preambleMs: number;
  payloadSymbols: number;
  payloadMs: number;
  totalMs: number;
}

/**
 * Semtech AN1200.13 Time-on-Air:
 *  Tsym = 2^SF / BW
 *  Tpreamble = (Npreamble + 4.25)·Tsym
 *  Npayload = 8 + max(ceil((8PL − 4SF + 28 + 16CRC − 20IH) / (4(SF − 2DE)))·(CR + 4), 0)
 */
export function timeOnAir(p: ToAParams): ToAResult {
  if (!isSpreadingFactor(p.sf)) throw new RangeError('SF must be 7–12');
  if (!isBandwidth(p.bwKHz)) throw new RangeError('BW must be 125/250/500 kHz');
  if (!Number.isFinite(p.payloadBytes) || p.payloadBytes < 0 || p.payloadBytes > 255) {
    throw new RangeError('Payload must be 0–255 bytes');
  }
  const preamble = p.preambleSymbols ?? 8;
  const ih = p.explicitHeader === false ? 1 : 0;
  const crc = p.crc === false ? 0 : 1;
  const tSym = Math.pow(2, p.sf) / (p.bwKHz * 1000); // seconds
  const ldro = p.lowDataRateOptimize ?? 'auto';
  const de = ldro === 'auto' ? (tSym * 1000 >= 16 ? 1 : 0) : ldro ? 1 : 0;
  const num = 8 * p.payloadBytes - 4 * p.sf + 28 + 16 * crc - 20 * ih;
  const den = 4 * (p.sf - 2 * de);
  const payloadSymbols = 8 + Math.max(Math.ceil(num / den) * (p.codingRate + 4), 0);
  const preambleMs = (preamble + 4.25) * tSym * 1000;
  const payloadMs = payloadSymbols * tSym * 1000;
  return {
    symbolTimeMs: tSym * 1000,
    preambleMs,
    payloadSymbols,
    payloadMs,
    totalMs: preambleMs + payloadMs,
  };
}

/** Duty cycle consumed (fraction 0..1) by `perHour` packets of `toaMs`. */
export function dutyCycleUsed(toaMs: number, perHour: number): number {
  return (toaMs * perHour) / 3_600_000;
}

/** Max packets/hour allowed by a duty-cycle fraction. */
export function maxPacketsPerHour(toaMs: number, dutyCycle: number): number {
  if (toaMs <= 0) return Infinity;
  return Math.floor((dutyCycle * 3_600_000) / toaMs);
}

/** Lowest SF in [sfMin, sfMax] whose margin (rssi − sens) ≥ fadeMargin; null if none. */
export function minViableSf(
  rssiDbm: number,
  bwKHz: BandwidthKHz,
  noiseFigureDb: number,
  fadeMarginDb: number,
  sfMin: SpreadingFactor = 7,
  sfMax: SpreadingFactor = 12,
): SpreadingFactor | null {
  for (const sf of SPREADING_FACTORS) {
    if (sf < sfMin || sf > sfMax) continue;
    if (rssiDbm - sensitivityDbm(sf, bwKHz, noiseFigureDb) >= fadeMarginDb) return sf;
  }
  return null;
}

export const codingRateLabel = (cr: CodingRate): string => `4/${cr + 4}`;
