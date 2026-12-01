/**
 * Coarse coverage grid. Each cell centre is evaluated as a virtual "reference node" against every
 * gateway; the best gateway (max min(UL,DL) margin) wins. Rendering is done separately with
 * canvas bilinear smoothing, so a ~1 m grid looks continuous.
 */
import type { PhySettings, SpreadingFactor } from './types';
import { computeLink, type Endpoint, type Scene } from './propagation';

export interface HeatmapGrid {
  cols: number;
  rows: number;
  /** Cell size in metres. */
  cellM: number;
  ulRssi: Float32Array;
  dlRssi: Float32Array;
  /** min(UL, DL) margin of the best gateway, dB */
  margin: Float32Array;
  /** Achievable SF per cell (0 = unreachable). */
  sf: Uint8Array;
  /** Number of gateways meeting the fade margin per cell. */
  redundancy: Uint8Array;
  computeMs: number;
}

export interface HeatmapRequest {
  widthM: number;
  heightM: number;
  cellM: number;
  /** Hard cap on cells per axis (cell size grows to respect it). */
  maxAxisCells?: number;
}

export function gridDims(req: HeatmapRequest): { cols: number; rows: number; cellM: number } {
  if (!(req.widthM > 0) || !(req.heightM > 0)) throw new RangeError('Plan dimensions must be > 0');
  if (!(req.cellM > 0)) throw new RangeError('Cell size must be > 0');
  const maxAxis = req.maxAxisCells ?? 160;
  const cellM = Math.max(req.cellM, req.widthM / maxAxis, req.heightM / maxAxis);
  return { cols: Math.max(1, Math.ceil(req.widthM / cellM)), rows: Math.max(1, Math.ceil(req.heightM / cellM)), cellM };
}

export function computeHeatmap(
  scene: Scene,
  gateways: Endpoint[],
  refNode: Endpoint,
  phy: PhySettings,
  req: HeatmapRequest,
): HeatmapGrid {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { cols, rows, cellM } = gridDims(req);
  const n = cols * rows;
  const ulRssi = new Float32Array(n).fill(-200);
  const dlRssi = new Float32Array(n).fill(-200);
  const margin = new Float32Array(n).fill(-200);
  const sf = new Uint8Array(n);
  const redundancy = new Uint8Array(n);
  const node: Endpoint = { ...refNode, pos: { x: 0, y: 0 } };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      node.pos.x = (c + 0.5) * cellM;
      node.pos.y = (r + 0.5) * cellM;
      let bestM = -Infinity;
      for (const gw of gateways) {
        const l = computeLink(scene, gw, node, phy, phy.planningSf, false);
        const m = Math.min(l.uplink.marginDb, l.downlink.marginDb);
        if (m >= phy.fadeMarginDb) redundancy[i]++;
        if (l.uplink.rssiDbm > ulRssi[i]) ulRssi[i] = l.uplink.rssiDbm;
        if (l.downlink.rssiDbm > dlRssi[i]) dlRssi[i] = l.downlink.rssiDbm;
        if (m > bestM) {
          bestM = m;
          const sUl = l.uplink.minSf;
          const sDl = l.downlink.minSf;
          sf[i] = sUl && sDl ? (Math.max(sUl, sDl) as SpreadingFactor) : 0;
        }
      }
      margin[i] = gateways.length ? bestM : -200;
    }
  }
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { cols, rows, cellM, ulRssi, dlRssi, margin, sf, redundancy, computeMs: t1 - t0 };
}

/** Fraction of cells meeting the fade margin target (coverage %). */
export function coverageFraction(grid: HeatmapGrid, fadeMarginDb: number): number {
  let ok = 0;
  for (let i = 0; i < grid.margin.length; i++) if (grid.margin[i] >= fadeMarginDb) ok++;
  return grid.margin.length ? ok / grid.margin.length : 0;
}

// ---------------------------------------------------------------------------------------------
// Colour maps (returns [r,g,b,a])
// ---------------------------------------------------------------------------------------------

type RGBA = [number, number, number, number];
const STOPS: Array<[number, [number, number, number]]> = [
  [0, [127, 29, 29]],
  [0.2, [220, 38, 38]],
  [0.4, [249, 115, 22]],
  [0.6, [234, 179, 8]],
  [0.8, [132, 204, 22]],
  [1, [22, 163, 74]],
];

export function ramp(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  for (let i = 0; i < STOPS.length - 1; i++) {
    const [t0, c0] = STOPS[i];
    const [t1, c1] = STOPS[i + 1];
    if (x <= t1) {
      const f = (x - t0) / (t1 - t0);
      return [c0[0] + (c1[0] - c0[0]) * f, c0[1] + (c1[1] - c0[1]) * f, c0[2] + (c1[2] - c0[2]) * f];
    }
  }
  return STOPS[STOPS.length - 1][1];
}

export const SF_COLORS: Record<number, [number, number, number]> = {
  7: [22, 163, 74],
  8: [101, 163, 13],
  9: [202, 138, 4],
  10: [234, 88, 12],
  11: [220, 38, 38],
  12: [147, 51, 234],
};

export function rssiColor(rssi: number, min = -140, max = -60, alpha = 170): RGBA {
  if (rssi <= -199) return [0, 0, 0, 0];
  const [r, g, b] = ramp((rssi - min) / (max - min));
  return [r, g, b, alpha];
}

export function marginColor(m: number, fade: number, alpha = 170): RGBA {
  if (m <= -199) return [0, 0, 0, 0];
  if (m < 0) return [127, 29, 29, alpha];
  // 0 .. fade → red→yellow; fade .. fade+20 → yellow→green
  const t = m < fade ? (m / Math.max(fade, 1)) * 0.6 : 0.6 + Math.min(1, (m - fade) / 20) * 0.4;
  const [r, g, b] = ramp(t);
  return [r, g, b, alpha];
}

export function redundancyColor(count: number, target: number, alpha = 160): RGBA {
  if (count === 0) return [127, 29, 29, alpha];
  if (count < target) return [234, 179, 8, alpha];
  if (count === target) return [22, 163, 74, alpha];
  return [37, 99, 235, alpha];
}

export function sfColor(sf: number, alpha = 170): RGBA {
  if (!sf) return [60, 10, 10, alpha];
  const c = SF_COLORS[sf];
  return [c[0], c[1], c[2], alpha];
}
