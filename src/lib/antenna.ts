/**
 * Antenna patterns: angular gain lookup G(az, el), presets, and file parsers
 * (CSV / JSON pattern tables, Planet .msi, Touchstone .s1p/.s2p).
 *
 * Gain model:  G(az, el) = G_peak + A(az) + E(el)          (separable, A,E ≤ 0 dB)
 *          or  G(az, el) = G_peak + T(az, el)               (bilinear on a full 2-D grid)
 * where az/el are *relative to boresight* (heading / downtilt applied by the caller).
 */
import type { AntennaPattern, RfFileInfo } from './types';
import { wrap180, wrap360 } from './geometry';

// ---------------------------------------------------------------------------------------------
// Interpolation
// ---------------------------------------------------------------------------------------------

/** Circular linear interpolation over [angle, value] pairs (angles in degrees, any order). */
export function interpCircular(table: Array<[number, number]>, angleDeg: number): number {
  if (table.length === 0) return 0;
  if (table.length === 1) return table[0][1];
  const pts = table.map(([a, v]) => [wrap360(a), v] as [number, number]).sort((p, q) => p[0] - q[0]);
  const a = wrap360(angleDeg);
  const n = pts.length;
  const hi = pts.findIndex((p) => p[0] >= a);
  let a0: number;
  let a1: number;
  let v0: number;
  let v1: number;
  if (hi === -1) {
    [a0, v0] = pts[n - 1];
    a1 = pts[0][0] + 360;
    v1 = pts[0][1];
  } else if (hi === 0) {
    if (pts[0][0] === a) return pts[0][1];
    a0 = pts[n - 1][0] - 360;
    v0 = pts[n - 1][1];
    [a1, v1] = pts[0];
  } else {
    [a0, v0] = pts[hi - 1];
    [a1, v1] = pts[hi];
  }
  const span = a1 - a0;
  return span < 1e-9 ? v0 : v0 + ((v1 - v0) * (a - a0)) / span;
}

/** Linear interpolation on a monotonic axis with clamping. */
export function interpLinear(table: Array<[number, number]>, x: number): number {
  if (table.length === 0) return 0;
  const pts = [...table].sort((p, q) => p[0] - q[0]);
  if (x <= pts[0][0]) return pts[0][1];
  if (x >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    if (x >= x0 && x <= x1) return x1 - x0 < 1e-12 ? y0 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return pts[pts.length - 1][1];
}

function bilinearGrid(grid: NonNullable<AntennaPattern['grid']>, az: number, el: number): number {
  const rows = grid.el.map((e, r) => [e, r] as [number, number]).sort((p, q) => p[0] - q[0]);
  const rowValue = (r: number): number =>
    interpCircular(
      grid.az.map((a, c) => [a, grid.relDb[r][c]] as [number, number]),
      az,
    );
  if (el <= rows[0][0]) return rowValue(rows[0][1]);
  if (el >= rows[rows.length - 1][0]) return rowValue(rows[rows.length - 1][1]);
  for (let i = 0; i < rows.length - 1; i++) {
    const [e0, r0] = rows[i];
    const [e1, r1] = rows[i + 1];
    if (el >= e0 && el <= e1) {
      const t = e1 - e0 < 1e-12 ? 0 : (el - e0) / (e1 - e0);
      return rowValue(r0) * (1 - t) + rowValue(r1) * t;
    }
  }
  return rowValue(rows[0][1]);
}

/**
 * Gain in dBi toward a direction expressed *relative to boresight*:
 *  azRel = target bearing − antenna heading;  elRel = target elevation + downtilt.
 */
export function gainAt(pattern: AntennaPattern, azRelDeg: number, elRelDeg: number): number {
  const el = Math.max(-90, Math.min(90, elRelDeg));
  if (pattern.grid) return pattern.peakGainDbi + bilinearGrid(pattern.grid, azRelDeg, el);
  const a = pattern.azimuth?.length ? interpCircular(pattern.azimuth, azRelDeg) : 0;
  const e = pattern.elevation?.length ? interpLinear(pattern.elevation, el) : 0;
  // Separable model: floor at −40 dB below peak so nulls never become infinitely deep.
  return pattern.peakGainDbi + Math.max(-40, a + e);
}

/**
 * Pre-compiled 1°-resolution lookup table for hot loops (heatmap). Result matches `gainAt`
 * to within the linear-interpolation error between 1° samples (< 0.05 dB for real patterns).
 */
export type GainFn = (azRelDeg: number, elRelDeg: number) => number;
const compiled = new WeakMap<AntennaPattern, GainFn>();
export function compilePattern(pattern: AntennaPattern): GainFn {
  const hit = compiled.get(pattern);
  if (hit) return hit;
  let fn: GainFn;
  if (!pattern.grid && !pattern.azimuth?.length && !pattern.elevation?.length) {
    const g = pattern.peakGainDbi;
    fn = () => g;
  } else if (pattern.grid) {
    const t = new Float32Array(361 * 181);
    for (let e = 0; e <= 180; e++) for (let a = 0; a <= 360; a++) t[e * 361 + a] = gainAt(pattern, a, e - 90);
    fn = (az, el) => {
      const a = wrap360(az);
      const ee = Math.max(-90, Math.min(90, el)) + 90;
      const a0 = Math.floor(a);
      const e0 = Math.min(179, Math.floor(ee));
      const fa = a - a0;
      const fe = ee - e0;
      const r0 = t[e0 * 361 + a0] * (1 - fa) + t[e0 * 361 + a0 + 1] * fa;
      const r1 = t[(e0 + 1) * 361 + a0] * (1 - fa) + t[(e0 + 1) * 361 + a0 + 1] * fa;
      return r0 * (1 - fe) + r1 * fe;
    };
  } else {
    const A = new Float32Array(361);
    const E = new Float32Array(181);
    for (let a = 0; a <= 360; a++) A[a] = pattern.azimuth?.length ? interpCircular(pattern.azimuth, a) : 0;
    for (let e = 0; e <= 180; e++) E[e] = pattern.elevation?.length ? interpLinear(pattern.elevation, e - 90) : 0;
    const peak = pattern.peakGainDbi;
    fn = (az, el) => {
      const a = wrap360(az);
      const a0 = Math.floor(a);
      const fa = a - a0;
      const ee = Math.max(-90, Math.min(90, el)) + 90;
      const e0 = Math.min(179, Math.floor(ee));
      const fe = ee - e0;
      const av = A[a0] * (1 - fa) + A[a0 + 1] * fa;
      const ev = E[e0] * (1 - fe) + E[e0 + 1] * fe;
      return peak + Math.max(-40, av + ev);
    };
  }
  compiled.set(pattern, fn);
  return fn;
}

/** Gain toward a world direction given antenna orientation. */
export function orientedGain(
  pattern: AntennaPattern,
  bearingToTargetDeg: number,
  elevationToTargetDeg: number,
  headingDeg: number,
  downtiltDeg: number,
): number {
  return gainAt(pattern, wrap180(bearingToTargetDeg - headingDeg), elevationToTargetDeg + downtiltDeg);
}

/** Normalise a [angle, gain] table: returns peak and the table relative to peak (≤ 0). */
export function normaliseTable(t: Array<[number, number]>): { peak: number; rel: Array<[number, number]> } {
  const peak = Math.max(...t.map((p) => p[1]));
  return { peak, rel: t.map(([a, g]) => [a, g - peak]) };
}

export function isDirectional(p: AntennaPattern): boolean {
  if (p.grid) return true;
  if (!p.azimuth || p.azimuth.length < 2) return false;
  const vals = p.azimuth.map((x) => x[1]);
  return Math.max(...vals) - Math.min(...vals) > 3;
}

// ---------------------------------------------------------------------------------------------
// Presets / scalar fallback (3GPP TR 36.814 parabolic model)
// ---------------------------------------------------------------------------------------------

export interface ScalarSpec {
  peakGainDbi: number;
  /** Horizontal half-power beamwidth; ≥ 360 = omni. */
  azBeamwidthDeg: number;
  /** Vertical half-power beamwidth. */
  elBeamwidthDeg: number;
  frontToBackDb?: number;
  sideLobeDb?: number;
}

/** Build a pattern from scalar data: A(φ) = −min(12(φ/φ3dB)², FB), E(θ) = −min(12(θ/θ3dB)², SLA). */
export function patternFromScalar(s: ScalarSpec): AntennaPattern {
  if (!Number.isFinite(s.peakGainDbi)) throw new Error('Peak gain must be a number');
  if (!(s.elBeamwidthDeg > 0) || !(s.azBeamwidthDeg > 0)) throw new Error('Beamwidths must be > 0°');
  const fb = s.frontToBackDb ?? 25;
  const sla = s.sideLobeDb ?? 20;
  const azimuth: Array<[number, number]> = [];
  if (s.azBeamwidthDeg < 360) {
    for (let a = -180; a < 180; a += 5) azimuth.push([wrap360(a), -Math.min(12 * (a / s.azBeamwidthDeg) ** 2, fb)]);
  }
  const elevation: Array<[number, number]> = [];
  for (let e = -90; e <= 90; e += 5) elevation.push([e, -Math.min(12 * (e / s.elBeamwidthDeg) ** 2, sla)]);
  return { peakGainDbi: s.peakGainDbi, azimuth: azimuth.length ? azimuth : undefined, elevation };
}

export const PRESET_PATTERNS: Record<string, { label: string; pattern: AntennaPattern; provides: string }> = {
  isotropic: { label: 'Isotropic (0 dBi)', pattern: { peakGainDbi: 0 }, provides: 'Ideal isotropic radiator' },
  dipole: {
    label: 'Half-wave dipole (2.15 dBi)',
    pattern: patternFromScalar({ peakGainDbi: 2.15, azBeamwidthDeg: 360, elBeamwidthDeg: 78, sideLobeDb: 25 }),
    provides: 'Omni azimuth, 78° vertical HPBW',
  },
  collinear6: {
    label: 'Collinear omni (6 dBi)',
    pattern: patternFromScalar({ peakGainDbi: 6, azBeamwidthDeg: 360, elBeamwidthDeg: 25, sideLobeDb: 18 }),
    provides: 'Omni azimuth, 25° vertical HPBW',
  },
  patch9: {
    label: 'Sector / patch (9 dBi, 65°)',
    pattern: patternFromScalar({ peakGainDbi: 9, azBeamwidthDeg: 65, elBeamwidthDeg: 35, frontToBackDb: 22 }),
    provides: '65° H × 35° V sector',
  },
  pcb: {
    label: 'Embedded PCB antenna (−2 dBi)',
    pattern: patternFromScalar({ peakGainDbi: -2, azBeamwidthDeg: 300, elBeamwidthDeg: 90, frontToBackDb: 6 }),
    provides: 'Near-omni, slightly lossy PCB trace',
  },
};

// ---------------------------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------------------------

export interface ParsedAntenna {
  name?: string;
  company?: string;
  pattern: AntennaPattern;
  info: RfFileInfo;
}

export class AntennaParseError extends Error {}

const numOrNaN = (s: string | undefined): number => (s === undefined ? NaN : Number(s.trim()));

/** Detect dBi vs normalised dB: normalised tables peak at ~0 and are all ≤ 0. */
function resolveUnits(values: number[], declared?: string): 'dBi' | 'dB' {
  if (declared) {
    const d = declared.toLowerCase();
    if (d.includes('dbi')) return 'dBi';
    if (d.includes('dbd')) return 'dBi';
    if (d === 'db' || d.includes('norm') || d.includes('rel')) return 'dB';
  }
  const max = Math.max(...values);
  return Math.abs(max) < 0.05 && values.every((v) => v <= 0.05) ? 'dB' : 'dBi';
}

/**
 * CSV pattern table. Accepted layouts (header row required, comma/semicolon/tab separated):
 *   azimuth,gain                      – azimuth cut
 *   elevation,gain                    – elevation cut
 *   plane,angle,gain                  – plane ∈ {az, h, horizontal, el, v, vertical}
 *   azimuth,elevation,gain            – full 2-D grid
 * Optional comment lines: "# peak_gain_dbi=8.5", "# units=dB", "# name=…", "# company=…", "# frequency_mhz=866".
 */
export function parsePatternCsv(text: string, fileName = 'pattern.csv'): ParsedAntenna {
  const meta: Record<string, string> = {};
  const rows: string[][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const m = line.slice(1).match(/^\s*([\w ]+?)\s*[=:]\s*(.+)$/);
      if (m) meta[m[1].trim().toLowerCase().replace(/\s+/g, '_')] = m[2].trim();
      continue;
    }
    rows.push(line.split(/[,;\t]/).map((c) => c.trim()));
  }
  if (rows.length < 2) throw new AntennaParseError('CSV needs a header row and at least one data row.');
  const header = rows[0].map((h) => h.toLowerCase());
  const col = (...names: string[]): number => header.findIndex((h) => names.some((n) => h.startsWith(n)));
  const iPlane = col('plane', 'cut');
  const iAz = col('az', 'phi', 'horiz');
  const iEl = col('el', 'theta', 'vert', 'tilt');
  const iGain = col('gain', 'db', 'value', 'level');
  const iAngle = col('angle', 'deg');
  if (iGain < 0) throw new AntennaParseError('CSV header must include a "gain" column.');
  const warnings: string[] = [];
  const data = rows.slice(1);
  const unitsHint = meta.units ?? (header[iGain].includes('dbi') ? 'dBi' : header[iGain].includes('(db)') ? 'dB' : undefined);

  let azimuth: Array<[number, number]> = [];
  let elevation: Array<[number, number]> = [];
  let grid: AntennaPattern['grid'];
  let bad = 0;

  if (iPlane >= 0 && iAngle >= 0) {
    for (const r of data) {
      const ang = numOrNaN(r[iAngle]);
      const g = numOrNaN(r[iGain]);
      if (!Number.isFinite(ang) || !Number.isFinite(g)) {
        bad++;
        continue;
      }
      const p = (r[iPlane] ?? '').toLowerCase();
      if (p.startsWith('az') || p.startsWith('h')) azimuth.push([ang, g]);
      else if (p.startsWith('el') || p.startsWith('v')) elevation.push([ang, g]);
      else bad++;
    }
  } else if (iAz >= 0 && iEl >= 0) {
    const azSet = new Set<number>();
    const elSet = new Set<number>();
    const vals = new Map<string, number>();
    for (const r of data) {
      const a = numOrNaN(r[iAz]);
      const e = numOrNaN(r[iEl]);
      const g = numOrNaN(r[iGain]);
      if (![a, e, g].every(Number.isFinite)) {
        bad++;
        continue;
      }
      azSet.add(a);
      elSet.add(e);
      vals.set(`${a}|${e}`, g);
    }
    const az = [...azSet].sort((x, y) => x - y);
    const el = [...elSet].sort((x, y) => x - y);
    const all = [...vals.values()];
    if (!all.length) throw new AntennaParseError('No numeric rows found in 2-D table.');
    const units = resolveUnits(all, unitsHint);
    const peak = units === 'dBi' ? Math.max(...all) : Number(meta.peak_gain_dbi ?? NaN);
    const relDb = el.map((e) =>
      az.map((a) => {
        const v = vals.get(`${a}|${e}`);
        if (v === undefined) return -40;
        return units === 'dBi' ? v - peak : v;
      }),
    );
    if (vals.size !== az.length * el.length) warnings.push('Grid has missing az/el cells; filled with −40 dB.');
    if (!Number.isFinite(peak)) {
      warnings.push('Normalised table without "# peak_gain_dbi=" — assumed 0 dBi peak; enter peak gain manually.');
    }
    if (el.some((e) => e < -90 || e > 90)) throw new AntennaParseError('Elevation angles must be within −90…90°.');
    grid = { az, el, relDb };
    return finish(Number.isFinite(peak) ? peak : 0, undefined, undefined, grid);
  } else if (iAz >= 0 || iEl >= 0 || iAngle >= 0) {
    const iA = iAz >= 0 ? iAz : iEl >= 0 ? iEl : iAngle;
    const target = iEl >= 0 && iAz < 0 ? elevation : azimuth;
    for (const r of data) {
      const ang = numOrNaN(r[iA]);
      const g = numOrNaN(r[iGain]);
      if (!Number.isFinite(ang) || !Number.isFinite(g)) {
        bad++;
        continue;
      }
      target.push([ang, g]);
    }
  } else {
    throw new AntennaParseError('CSV header must include azimuth/elevation/angle columns.');
  }
  if (bad) warnings.push(`${bad} malformed row(s) skipped.`);
  if (!azimuth.length && !elevation.length) throw new AntennaParseError('No valid pattern rows found.');
  if (elevation.some(([e]) => e < -90 || e > 90)) throw new AntennaParseError('Elevation angles must be within −90…90°.');

  const all = [...azimuth, ...elevation].map((p) => p[1]);
  const units = resolveUnits(all, unitsHint);
  let peak: number;
  if (units === 'dBi') {
    peak = Math.max(...all);
    azimuth = azimuth.map(([a, g]) => [a, g - peak]);
    elevation = elevation.map(([e, g]) => [e, g - peak]);
  } else {
    peak = Number(meta.peak_gain_dbi ?? NaN);
    if (!Number.isFinite(peak)) {
      warnings.push('Normalised (dB) table without "# peak_gain_dbi=" — assumed 0 dBi; set peak gain manually.');
      peak = 0;
    }
  }
  return finish(peak, azimuth, elevation, undefined);

  function finish(
    peakGain: number,
    az?: Array<[number, number]>,
    el?: Array<[number, number]>,
    g?: AntennaPattern['grid'],
  ): ParsedAntenna {
    const provides: string[] = [];
    if (g) provides.push(`2-D az×el grid (${g.az.length}×${g.el.length})`);
    if (az?.length) provides.push(`Azimuth cut (${az.length} pts)`);
    if (el?.length) provides.push(`Elevation cut (${el.length} pts)`);
    if (az?.length && !el?.length) warnings.push('Azimuth only — elevation assumed flat (enter beamwidth if known).');
    provides.push(`Peak gain ${peakGain.toFixed(2)} dBi`);
    const freq = Number(meta.frequency_mhz ?? meta.frequency ?? NaN);
    return {
      name: meta.name,
      company: meta.company ?? meta.make ?? meta.manufacturer,
      pattern: { peakGainDbi: peakGain, azimuth: az?.length ? az : undefined, elevation: el?.length ? el : undefined, grid: g },
      info: { kind: 'csv', fileName, provides, frequencyMHz: Number.isFinite(freq) ? freq : undefined, warnings },
    };
  }
}

/**
 * JSON pattern:
 * { "name", "company", "frequencyMHz", "peakGainDbi", "units": "dBi"|"dB",
 *   "azimuth": [{"angle":0,"gain":8.5}, …] | [[0,8.5], …],
 *   "elevation": [...],
 *   "grid": {"az":[…], "el":[…], "gain":[[…]]} }
 */
export function parsePatternJson(text: string, fileName = 'pattern.json'): ParsedAntenna {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    throw new AntennaParseError(`Invalid JSON: ${(e as Error).message}`);
  }
  if (typeof obj !== 'object' || obj === null) throw new AntennaParseError('JSON root must be an object.');
  const o = obj as Record<string, unknown>;
  const warnings: string[] = [];
  const toPairs = (v: unknown, label: string): Array<[number, number]> => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new AntennaParseError(`"${label}" must be an array.`);
    return v.map((item, i) => {
      let a: number;
      let g: number;
      if (Array.isArray(item)) [a, g] = [Number(item[0]), Number(item[1])];
      else if (item && typeof item === 'object') {
        const it = item as Record<string, unknown>;
        a = Number(it.angle ?? it.az ?? it.el ?? it.deg);
        g = Number(it.gain ?? it.db ?? it.value);
      } else throw new AntennaParseError(`"${label}[${i}]" must be [angle, gain] or {angle, gain}.`);
      if (!Number.isFinite(a) || !Number.isFinite(g)) throw new AntennaParseError(`"${label}[${i}]" is not numeric.`);
      return [a, g];
    });
  };
  let az = toPairs(o.azimuth, 'azimuth');
  let el = toPairs(o.elevation, 'elevation');
  let grid: AntennaPattern['grid'];
  const gridRaw = o.grid as Record<string, unknown> | undefined;
  if (gridRaw) {
    const ga = gridRaw.az as number[];
    const ge = gridRaw.el as number[];
    const gg = (gridRaw.gain ?? gridRaw.relDb) as number[][];
    if (!Array.isArray(ga) || !Array.isArray(ge) || !Array.isArray(gg) || gg.length !== ge.length || gg.some((r) => r.length !== ga.length)) {
      throw new AntennaParseError('grid must have az[], el[] and gain[el][az] with matching sizes.');
    }
    grid = { az: ga.map(Number), el: ge.map(Number), relDb: gg.map((r) => r.map(Number)) };
  }
  if (!az.length && !el.length && !grid && o.peakGainDbi === undefined) {
    throw new AntennaParseError('JSON must contain azimuth, elevation, grid, or peakGainDbi.');
  }
  if (el.some(([e]) => e < -90 || e > 90)) throw new AntennaParseError('Elevation angles must be within −90…90°.');
  const allVals = [...az, ...el].map((p) => p[1]).concat(grid ? grid.relDb.flat() : []);
  const units = allVals.length ? resolveUnits(allVals, typeof o.units === 'string' ? o.units : undefined) : 'dB';
  let peak = Number(o.peakGainDbi);
  if (units === 'dBi' && allVals.length) {
    const p = Math.max(...allVals);
    if (Number.isFinite(peak) && Math.abs(peak - p) > 0.5) warnings.push(`peakGainDbi (${peak}) differs from table max (${p.toFixed(2)}); using table.`);
    peak = p;
    az = az.map(([a, g]) => [a, g - p]);
    el = el.map(([e, g]) => [e, g - p]);
    if (grid) grid = { ...grid, relDb: grid.relDb.map((r) => r.map((v) => v - p)) };
  }
  if (!Number.isFinite(peak)) {
    warnings.push('No peakGainDbi given — assumed 0 dBi.');
    peak = 0;
  }
  const provides: string[] = [];
  if (grid) provides.push(`2-D grid (${grid.az.length}×${grid.el.length})`);
  if (az.length) provides.push(`Azimuth cut (${az.length} pts)`);
  if (el.length) provides.push(`Elevation cut (${el.length} pts)`);
  if (!az.length && !el.length && !grid) provides.push('Scalar peak gain only');
  provides.push(`Peak gain ${peak.toFixed(2)} dBi`);
  const freq = Number(o.frequencyMHz);
  return {
    name: typeof o.name === 'string' ? o.name : undefined,
    company: typeof o.company === 'string' ? o.company : undefined,
    pattern: { peakGainDbi: peak, azimuth: az.length ? az : undefined, elevation: el.length ? el : undefined, grid },
    info: { kind: 'json', fileName, provides, frequencyMHz: Number.isFinite(freq) ? freq : undefined, warnings },
  };
}

/**
 * Planet / NSMA-style .msi:
 *   NAME xyz / MAKE … / FREQUENCY 866 / GAIN 8.5 dBi (or dBd) / TILT … /
 *   HORIZONTAL 360  then "angle attenuation_dB" lines (attenuation positive = below peak)
 *   VERTICAL 360    angles: 0 = horizon, 90 = straight down, 270 = straight up.
 */
export function parseMsi(text: string, fileName = 'antenna.msi'): ParsedAntenna {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const meta: Record<string, string> = {};
  const az: Array<[number, number]> = [];
  const el: Array<[number, number]> = [];
  let section: 'h' | 'v' | null = null;
  let remaining = 0;
  const warnings: string[] = [];
  for (const line of lines) {
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if ((key === 'HORIZONTAL' || key === 'VERTICAL') && parts.length >= 2 && Number.isFinite(Number(parts[1]))) {
      section = key === 'HORIZONTAL' ? 'h' : 'v';
      remaining = Number(parts[1]);
      continue;
    }
    if (section && remaining > 0 && parts.length >= 2 && Number.isFinite(Number(parts[0])) && Number.isFinite(Number(parts[1]))) {
      const ang = Number(parts[0]);
      const att = Number(parts[1]);
      if (section === 'h') az.push([ang, -Math.abs(att)]);
      else {
        // MSI vertical angle (0 horizon, 90 down) → elevation (+ up)
        const e = wrap180(-ang);
        if (e >= -90 && e <= 90) el.push([e, -Math.abs(att)]);
      }
      remaining--;
      if (remaining === 0) section = null;
      continue;
    }
    section = null;
    meta[key] = parts.slice(1).join(' ');
  }
  if (!meta.GAIN && !az.length) throw new AntennaParseError('Not a valid .msi file: no GAIN or HORIZONTAL section found.');
  let peak = 0;
  if (meta.GAIN) {
    const m = meta.GAIN.match(/(-?[\d.]+)\s*(dbi|dbd)?/i);
    if (!m) throw new AntennaParseError(`Cannot parse GAIN "${meta.GAIN}".`);
    peak = Number(m[1]) + (m[2]?.toLowerCase() === 'dbd' ? 2.15 : 0);
    if (!m[2]) warnings.push('GAIN unit missing; assumed dBi.');
  } else warnings.push('GAIN missing; assumed 0 dBi.');
  // Collapse duplicate elevations (front/back halves of the vertical cut) keeping the front half.
  const elMap = new Map<number, number>();
  for (const [e, g] of el) if (!elMap.has(e)) elMap.set(e, g);
  const elevation = [...elMap.entries()].sort((a, b) => a[0] - b[0]);
  const provides = [`Peak gain ${peak.toFixed(2)} dBi`];
  if (az.length) provides.push(`Horizontal cut (${az.length} pts)`);
  if (elevation.length) provides.push(`Vertical cut (${elevation.length} pts)`);
  if (!az.length && !elevation.length) {
    provides.push('Scalar gain only — no pattern tables');
    warnings.push('No pattern tables; antenna treated as omni with peak gain.');
  }
  const freq = Number((meta.FREQUENCY ?? '').split(/\s+/)[0]);
  if (meta.TILT && Number.isFinite(Number(meta.TILT.split(/\s+/)[0])) && Number(meta.TILT.split(/\s+/)[0]) !== 0) {
    warnings.push(`File declares electrical tilt ${meta.TILT}; already embedded in vertical cut.`);
  }
  return {
    name: meta.NAME,
    company: meta.MAKE ?? meta.MANUFACTURER,
    pattern: { peakGainDbi: peak, azimuth: az.length ? az : undefined, elevation: elevation.length ? elevation : undefined },
    info: { kind: 'msi', fileName, provides, frequencyMHz: Number.isFinite(freq) && freq > 0 ? freq : undefined, warnings },
  };
}

export interface TouchstonePoint {
  freqHz: number;
  /** Complex S-parameters as [re, im]; s21 only for 2-port. */
  s11: [number, number];
  s21?: [number, number];
}

/** Parse Touchstone v1 (.s1p/.s2p). Option line: # <Hz|kHz|MHz|GHz> S <RI|MA|DB> R <Z0>. */
export function parseTouchstone(text: string, ports: 1 | 2): TouchstonePoint[] {
  let unit = 1e9;
  let fmt: 'RI' | 'MA' | 'DB' = 'MA';
  const toks: number[] = [];
  let sawOption = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/!.*$/, '').trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      sawOption = true;
      const p = line.slice(1).trim().toUpperCase().split(/\s+/);
      for (const t of p) {
        if (t === 'HZ') unit = 1;
        else if (t === 'KHZ') unit = 1e3;
        else if (t === 'MHZ') unit = 1e6;
        else if (t === 'GHZ') unit = 1e9;
        else if (t === 'RI' || t === 'MA' || t === 'DB') fmt = t;
      }
      if (p.includes('Y') || p.includes('Z') || p.includes('H') || p.includes('G')) {
        throw new AntennaParseError('Only S-parameter Touchstone files are supported.');
      }
      continue;
    }
    for (const t of line.split(/\s+/)) {
      const v = Number(t);
      if (!Number.isFinite(v)) throw new AntennaParseError(`Non-numeric token "${t}" in Touchstone data.`);
      toks.push(v);
    }
  }
  if (!sawOption) throw new AntennaParseError('Touchstone option line ("# MHz S MA R 50") missing.');
  const per = ports === 1 ? 3 : 9;
  if (toks.length < per || toks.length % per !== 0) {
    throw new AntennaParseError(`Expected ${per} values per frequency row for a ${ports}-port file.`);
  }
  const toComplex = (a: number, b: number): [number, number] => {
    if (fmt === 'RI') return [a, b];
    const mag = fmt === 'DB' ? Math.pow(10, a / 20) : a;
    const ang = (b * Math.PI) / 180;
    return [mag * Math.cos(ang), mag * Math.sin(ang)];
  };
  const out: TouchstonePoint[] = [];
  for (let i = 0; i < toks.length; i += per) {
    const f = toks[i] * unit;
    if (!(f > 0)) throw new AntennaParseError('Frequencies must be positive.');
    const pt: TouchstonePoint = { freqHz: f, s11: toComplex(toks[i + 1], toks[i + 2]) };
    if (ports === 2) pt.s21 = toComplex(toks[i + 3], toks[i + 4]);
    out.push(pt);
  }
  return out.sort((a, b) => a.freqHz - b.freqHz);
}

const mag = (c: [number, number]): number => Math.hypot(c[0], c[1]);

/** Interpolate |S11| (and |S21|) at a target frequency and derive RF losses. */
export function analyseTouchstone(points: TouchstonePoint[], targetMHz: number): Omit<RfFileInfo, 'kind' | 'fileName' | 'provides' | 'warnings'> & { warnings: string[] } {
  const warnings: string[] = [];
  const f = targetMHz * 1e6;
  const fMin = points[0].freqHz;
  const fMax = points[points.length - 1].freqHz;
  if (f < fMin || f > fMax) warnings.push(`Target ${targetMHz} MHz outside file range (${(fMin / 1e6).toFixed(1)}–${(fMax / 1e6).toFixed(1)} MHz); nearest point used.`);
  const s11 = interpLinear(points.map((p) => [p.freqHz, mag(p.s11)]), f);
  const gamma = Math.min(0.999, Math.max(1e-6, s11));
  const rl = -20 * Math.log10(gamma);
  const vswr = (1 + gamma) / (1 - gamma);
  const mismatch = -10 * Math.log10(1 - gamma * gamma);
  let il: number | undefined;
  if (points[0].s21) {
    const s21 = interpLinear(points.map((p) => [p.freqHz, mag(p.s21!)]), f);
    il = -20 * Math.log10(Math.max(1e-6, s21));
  }
  if (vswr > 2) warnings.push(`VSWR ${vswr.toFixed(2)} at ${targetMHz} MHz — antenna may be poorly matched for this band.`);
  return { frequencyMHz: targetMHz, returnLossDb: rl, vswr, mismatchLossDb: mismatch, insertionLossDb: il, warnings };
}

export function parseTouchstoneFile(text: string, fileName: string, targetMHz: number): ParsedAntenna {
  const ports: 1 | 2 = /\.s1p$/i.test(fileName) ? 1 : 2;
  const pts = parseTouchstone(text, ports);
  const a = analyseTouchstone(pts, targetMHz);
  const provides = [
    `S11 return loss ${a.returnLossDb!.toFixed(2)} dB (VSWR ${a.vswr!.toFixed(2)}) @ ${targetMHz} MHz`,
    `Mismatch loss ${a.mismatchLossDb!.toFixed(2)} dB → added to cable loss`,
  ];
  if (a.insertionLossDb !== undefined) provides.push(`S21 insertion loss ${a.insertionLossDb.toFixed(2)} dB → added to cable loss`);
  provides.push('No angular pattern — enter peak gain / beamwidth or choose a preset');
  return {
    pattern: { peakGainDbi: 0 },
    info: { kind: ports === 1 ? 's1p' : 's2p', fileName, provides, ...a, warnings: a.warnings },
  };
}

/** Dispatch by extension. */
export function parseAntennaFile(text: string, fileName: string, targetMHz: number): ParsedAntenna {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (!text.trim()) throw new AntennaParseError('File is empty.');
  switch (ext) {
    case 'csv':
    case 'txt':
      return parsePatternCsv(text, fileName);
    case 'json':
      return parsePatternJson(text, fileName);
    case 'msi':
    case 'pln':
      return parseMsi(text, fileName);
    case 's1p':
    case 's2p':
      return parseTouchstoneFile(text, fileName, targetMHz);
    default:
      throw new AntennaParseError(`Unsupported file type ".${ext}". Use .csv, .json, .msi, .s1p or .s2p.`);
  }
}

/** Total extra RF loss implied by a profile's Touchstone data. */
export function fileLossDb(info: RfFileInfo): number {
  return (info.mismatchLossDb ?? 0) + (info.insertionLossDb ?? 0);
}
