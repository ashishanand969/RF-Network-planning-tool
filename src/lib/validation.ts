/** Input validation helpers returning human-readable messages (null = valid). */
import type { Project, Vec2 } from './types';
import { isBandwidth, isSpreadingFactor } from './lora';

export type Check = string | null;

export function checkNumber(v: number, label: string, opts: { min?: number; max?: number; positive?: boolean; integer?: boolean } = {}): Check {
  if (!Number.isFinite(v)) return `${label} must be a number.`;
  if (opts.integer && !Number.isInteger(v)) return `${label} must be a whole number.`;
  if (opts.positive && v <= 0) return `${label} must be greater than 0.`;
  if (opts.min !== undefined && v < opts.min) return `${label} must be ≥ ${opts.min}.`;
  if (opts.max !== undefined && v > opts.max) return `${label} must be ≤ ${opts.max}.`;
  return null;
}

export const checkSf = (v: number): Check => (isSpreadingFactor(v) ? null : 'SF must be an integer 7–12.');
export const checkBw = (v: number): Check => (isBandwidth(v) ? null : 'Bandwidth must be 125, 250 or 500 kHz.');
export const checkFrequency = (mhz: number): Check => checkNumber(mhz, 'Frequency', { positive: true, max: 6000 });

export function checkCoordinate(p: Vec2, width: number, height: number): Check {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return 'Coordinates must be numbers.';
  if (p.x < 0 || p.y < 0 || p.x > width || p.y > height) return 'Point lies outside the plan.';
  return null;
}

/** Project-level blocking issues and warnings shown in the status bar. */
export function validateProject(p: Project): { blocking: string[]; warnings: string[] } {
  const blocking: string[] = [];
  const warnings: string[] = [];
  if (!p.image) blocking.push('Upload a layout or load the sample to begin.');
  if (!p.pixelsPerMeter || !(p.pixelsPerMeter > 0)) blocking.push('Scale is not calibrated — draw a reference line in step 1 of the calibration panel.');
  if (!p.devices.some((d) => d.role === 'gateway')) warnings.push('No gateways placed.');
  if (!p.devices.some((d) => d.role === 'node')) warnings.push('No sensor nodes placed.');
  if (p.walls.some((w) => w.draft)) warnings.push('Draft walls are not yet accepted — they are ignored by the RF engine.');
  if (p.phy.sfMin > p.phy.sfMax) blocking.push('SF range is inverted (min > max).');
  const e = checkNumber(p.phy.fadeMarginDb, 'Fade margin', { min: 0, max: 40 });
  if (e) blocking.push(e);
  const pe = checkNumber(p.phy.payloadBytes, 'Payload', { min: 1, max: 222, integer: true });
  if (pe) blocking.push(pe);
  if (p.image) {
    for (const d of p.devices) {
      const c = checkCoordinate(d.pos, p.image.width, p.image.height);
      if (c) warnings.push(`${d.name}: ${c}`);
      if (!(d.heightM >= 0)) blocking.push(`${d.name}: height must be ≥ 0 m.`);
    }
  }
  for (const w of p.walls) {
    if (Math.hypot(w.a.x - w.b.x, w.a.y - w.b.y) < 1) warnings.push(`Wall ${w.id} has zero length.`);
  }
  return { blocking, warnings };
}

const FT = 0.3048;
const IN = 0.0254;

/**
 * Parse a real-world length into metres. Accepts:
 *   5.9 / 5.9 m / 590 cm / 5900 mm            (metric; bare numbers use `bareUnit`)
 *   19'4" / 19' 4" / 19ft 4in / 12 ft / 48 in (imperial)
 *   19/4                                       (US plan notation: feet/inches)
 */
export function parseLength(text: string, bareUnit: 'm' | 'ft' = 'm'): { meters: number } | { error: string } {
  const t = text.trim().toLowerCase().replace(/[’′]/g, "'").replace(/[”″]/g, '"').replace(/,/g, '.');
  if (!t) return { error: 'Enter a length.' };
  let m: RegExpMatchArray | null;
  let meters: number | null = null;
  if ((m = t.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/))) {
    if (Number(m[2]) >= 12) return { error: 'Plan notation is feet/inches — inches must be < 12.' };
    meters = Number(m[1]) * FT + Number(m[2]) * IN;
  } else if ((m = t.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)?)?$/))) {
    meters = Number(m[1]) * FT + (m[2] ? Number(m[2]) * IN : 0);
  } else if ((m = t.match(/^(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)$/))) {
    meters = Number(m[1]) * IN;
  } else if ((m = t.match(/^(\d+(?:\.\d+)?)\s*(m|cm|mm)?$/))) {
    const v = Number(m[1]);
    const u = m[2] ?? (bareUnit === 'ft' ? 'ft' : 'm');
    meters = u === 'cm' ? v / 100 : u === 'mm' ? v / 1000 : u === 'ft' ? v * FT : v;
  }
  if (meters === null || !Number.isFinite(meters)) return { error: `Can't read "${text}". Try 5.9 m, 19'4", or 19/4.` };
  if (meters <= 0) return { error: 'Length must be greater than 0.' };
  return { meters };
}
