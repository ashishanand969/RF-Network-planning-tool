/**
 * Regional regulatory presets and ERP/EIRP compliance.
 *   EIRP = P_tx + G_ant − L_cable          [dBm]
 *   ERP  = EIRP − 2.15                      [dBm]  (half-wave dipole reference)
 */
import type { RegionId, SpreadingFactor } from './types';

export const DIPOLE_DBI = 2.15;

export const eirpDbm = (txPowerDbm: number, antennaGainDbi: number, cableLossDb: number): number =>
  txPowerDbm + antennaGainDbi - cableLossDb;
export const erpFromEirp = (eirp: number): number => eirp - DIPOLE_DBI;
export const eirpFromErp = (erp: number): number => erp + DIPOLE_DBI;
export const dbmToMw = (dbm: number): number => Math.pow(10, dbm / 10);
export const mwToDbm = (mw: number): number => 10 * Math.log10(mw);

export interface RegCategory {
  id: string;
  name: string;
  /** Which quantity the legal limit is expressed in. */
  limitType: 'ERP' | 'EIRP';
  limitDbm: number;
  /** Optional cap on conducted power at the antenna port, dBm. */
  conductedLimitDbm?: number;
  /** Duty-cycle limits as fractions (null = no duty-cycle rule, e.g. FCC dwell-time instead). */
  endDeviceDutyCycle: number | null;
  gatewayDutyCycle: number | null;
  /** Max dwell time per transmission, ms (FCC 15.247 / some AS923 countries). */
  dwellTimeMs?: number;
  notes: string;
}

export interface RegionPreset {
  id: RegionId;
  name: string;
  centerFrequencyMHz: number;
  rangeMHz: [number, number];
  categories: RegCategory[];
  /** Largest SF usable on 125 kHz uplinks (US915 dwell time forbids SF11/12). */
  maxUplinkSf125: SpreadingFactor;
}

export const REGIONS: Record<RegionId, RegionPreset> = {
  IN865: {
    id: 'IN865',
    name: 'IN865–867 MHz (India, WPC G.S.R. 853(E))',
    centerFrequencyMHz: 866,
    rangeMHz: [865, 867],
    maxUplinkSf125: 12,
    categories: [
      {
        id: 'in-tracking',
        name: 'Tracking, Tracing & Data Acquisition',
        limitType: 'ERP',
        limitDbm: 27, // 500 mW ERP ≈ 29.15 dBm EIRP
        endDeviceDutyCycle: 0.025,
        gatewayDutyCycle: 0.1,
        notes: '500 mW ERP (≈29.15 dBm EIRP). End devices ≤ 2.5 % duty cycle, gateways ≤ 10 %.',
      },
      {
        id: 'in-nonspecific',
        name: 'Non-Specific Short-Range Devices',
        limitType: 'ERP',
        limitDbm: 14, // 25 mW ERP
        endDeviceDutyCycle: 0.01,
        gatewayDutyCycle: 0.01,
        notes: '25 mW ERP (≈16.15 dBm EIRP), ≤ 1 % duty cycle.',
      },
    ],
  },
  EU868: {
    id: 'EU868',
    name: 'EU863–870 MHz (ETSI EN 300 220)',
    centerFrequencyMHz: 868.1,
    rangeMHz: [863, 870],
    maxUplinkSf125: 12,
    categories: [
      {
        id: 'eu-g1',
        name: 'Sub-band g1 (868.0–868.6 MHz)',
        limitType: 'ERP',
        limitDbm: 14,
        endDeviceDutyCycle: 0.01,
        gatewayDutyCycle: 0.01,
        notes: '25 mW ERP, 1 % duty cycle.',
      },
      {
        id: 'eu-g3',
        name: 'Sub-band g3 (869.4–869.65 MHz)',
        limitType: 'ERP',
        limitDbm: 27,
        endDeviceDutyCycle: 0.1,
        gatewayDutyCycle: 0.1,
        notes: '500 mW ERP, 10 % duty cycle (typically RX2 downlink).',
      },
    ],
  },
  US915: {
    id: 'US915',
    name: 'US902–928 MHz (FCC Part 15.247)',
    centerFrequencyMHz: 915,
    rangeMHz: [902, 928],
    maxUplinkSf125: 10,
    categories: [
      {
        id: 'us-fhss',
        name: 'Digital modulation / hybrid (15.247)',
        limitType: 'EIRP',
        limitDbm: 36,
        conductedLimitDbm: 30,
        endDeviceDutyCycle: null,
        gatewayDutyCycle: null,
        dwellTimeMs: 400,
        notes: '30 dBm conducted, 36 dBm EIRP (6 dBi antenna). 400 ms dwell time ⇒ SF ≤ 10 on 125 kHz uplinks.',
      },
    ],
  },
  AS923: {
    id: 'AS923',
    name: 'AS923 (915–928 MHz, varies by country)',
    centerFrequencyMHz: 923.2,
    rangeMHz: [915, 928],
    maxUplinkSf125: 12,
    categories: [
      {
        id: 'as-default',
        name: 'Default (16 dBm EIRP, 1 % DC)',
        limitType: 'EIRP',
        limitDbm: 16,
        endDeviceDutyCycle: 0.01,
        gatewayDutyCycle: 0.1,
        notes: '16 dBm EIRP typical; some countries impose 400 ms dwell time — check local rules.',
      },
      {
        id: 'as-dwell',
        name: 'Dwell-time limited (400 ms)',
        limitType: 'EIRP',
        limitDbm: 16,
        endDeviceDutyCycle: 0.01,
        gatewayDutyCycle: 0.1,
        dwellTimeMs: 400,
        notes: 'Uplink/downlink dwell time 400 ms (e.g. Japan/AS923 variants).',
      },
    ],
  },
};

export function getCategory(region: RegionId, categoryId: string): RegCategory {
  const r = REGIONS[region];
  return r.categories.find((c) => c.id === categoryId) ?? r.categories[0];
}

export interface ComplianceInput {
  txPowerDbm: number;
  antennaPeakGainDbi: number;
  cableLossDb: number;
  role: 'gateway' | 'node';
  /** Time on air per packet (ms) and packets per hour for duty-cycle checks. */
  toaMs?: number;
  packetsPerHour?: number;
}

export interface ComplianceResult {
  eirpDbm: number;
  erpDbm: number;
  limitType: 'ERP' | 'EIRP';
  limitDbm: number;
  /** Positive = headroom, negative = over the limit. */
  headroomDb: number;
  compliant: boolean;
  /** Max conducted TX power that still complies with this antenna/cable. */
  maxTxPowerDbm: number;
  dutyCycleUsed?: number;
  dutyCycleLimit: number | null;
  warnings: string[];
}

export function checkCompliance(region: RegionId, categoryId: string, i: ComplianceInput): ComplianceResult {
  const cat = getCategory(region, categoryId);
  const eirp = eirpDbm(i.txPowerDbm, i.antennaPeakGainDbi, i.cableLossDb);
  const erp = erpFromEirp(eirp);
  const measured = cat.limitType === 'ERP' ? erp : eirp;
  const headroom = cat.limitDbm - measured;
  const warnings: string[] = [];
  let maxTx = i.txPowerDbm + headroom;
  if (headroom < -1e-9) {
    warnings.push(
      `${cat.limitType} ${measured.toFixed(2)} dBm exceeds ${REGIONS[region].id} "${cat.name}" limit of ${cat.limitDbm} dBm ${cat.limitType} by ${(-headroom).toFixed(2)} dB.`,
    );
  }
  if (cat.conductedLimitDbm !== undefined) {
    maxTx = Math.min(maxTx, cat.conductedLimitDbm);
    if (i.txPowerDbm > cat.conductedLimitDbm + 1e-9) {
      warnings.push(`Conducted power ${i.txPowerDbm} dBm exceeds ${cat.conductedLimitDbm} dBm.`);
    }
  }
  const dcLimit = i.role === 'gateway' ? cat.gatewayDutyCycle : cat.endDeviceDutyCycle;
  let dcUsed: number | undefined;
  if (i.toaMs !== undefined && i.packetsPerHour !== undefined) {
    dcUsed = (i.toaMs * i.packetsPerHour) / 3_600_000;
    if (dcLimit !== null && dcUsed > dcLimit) {
      warnings.push(
        `Duty cycle ${(dcUsed * 100).toFixed(2)} % exceeds ${(dcLimit * 100).toFixed(1)} % limit for ${i.role === 'gateway' ? 'gateways' : 'end devices'}.`,
      );
    }
    if (cat.dwellTimeMs !== undefined && i.toaMs > cat.dwellTimeMs) {
      warnings.push(`Time-on-air ${i.toaMs.toFixed(0)} ms exceeds ${cat.dwellTimeMs} ms dwell-time limit.`);
    }
  }
  return {
    eirpDbm: eirp,
    erpDbm: erp,
    limitType: cat.limitType,
    limitDbm: cat.limitDbm,
    headroomDb: headroom,
    compliant: warnings.length === 0,
    maxTxPowerDbm: maxTx,
    dutyCycleUsed: dcUsed,
    dutyCycleLimit: dcLimit,
    warnings,
  };
}
