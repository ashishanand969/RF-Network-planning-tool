/**
 * Propagation + ray–wall engine + uplink/downlink link budget. Pure, UI-free.
 *
 *   PL(d)      = FSPL(1 m) + 10·n·log10(d)                     log-distance, d0 = 1 m
 *   FSPL(1 m)  = 20·log10(f_MHz) − 27.55
 *   two-ray    : beyond d_bp = 4·h_t·h_r/λ the slope becomes 40 dB/decade
 *   n          = n_clean (≈2.0–2.2) when walls/zones are explicit, else n_bulk (clutter folded in)
 *
 *   L_wall,i   = min( L_mat,i · m_i , C_obs ),   m_i = min(1/sin θ_i, k_graze) for thick walls, else 1
 *   L_zone,j   = min( α_j · ℓ_j  (dB/m × metres inside)  or  flat_j , C_obs )
 *   L_obs      = min( Σ L_wall + Σ L_zone , C_total )              diffraction / flanking cap
 *   L_slab     = N_slabs · L_slab
 *
 *   RSSI_DL = P_gw + G_gw(az,el) − L_c,gw − PL − L_obs − L_slab + G_node(az,el) − L_c,node − L_body
 *   RSSI_UL = P_node + G_node(az,el) − L_c,node − L_body − PL − L_obs − L_slab + G_gw(az,el) − L_c,gw
 *   margin  = RSSI − S(SF, BW, NF_rx),   SNR = RSSI − N(BW, NF_rx)
 */
import type {
  BandwidthKHz,
  Device,
  DeviceProfile,
  EnvironmentKind,
  Material,
  PhySettings,
  Project,
  PropagationSettings,
  SpreadingFactor,
  Vec2,
  ZoneLossMode,
} from './types';
import {
  bearingDeg,
  dist,
  grazingAngleDeg,
  rad2deg,
  segmentIntersection,
  segmentLengthInPolygon,
  segmentTouchesPolygon,
  wrap180,
} from './geometry';
import { compilePattern, fileLossDb, type GainFn } from './antenna';
import { minViableSf, noiseFloorDbm, sensitivityDbm, timeOnAir } from './lora';
import { REGIONS } from './regulatory';

export const SPEED_OF_LIGHT = 299_792_458;

// ---------------------------------------------------------------------------------------------
// Path loss
// ---------------------------------------------------------------------------------------------

export function fsplDb(distanceM: number, freqMHz: number): number {
  if (!(freqMHz > 0)) throw new RangeError('Frequency must be > 0 MHz');
  const d = Math.max(distanceM, 0.1);
  return 20 * Math.log10(d) + 20 * Math.log10(freqMHz) - 27.55;
}

export function logDistanceDb(distanceM: number, freqMHz: number, n: number, d0M = 1): number {
  if (!(n > 0)) throw new RangeError('Path-loss exponent must be > 0');
  const d = Math.max(distanceM, d0M);
  return fsplDb(d0M, freqMHz) + 10 * n * Math.log10(d / d0M);
}

export function breakpointDistanceM(hTxM: number, hRxM: number, freqMHz: number): number {
  const lambda = SPEED_OF_LIGHT / (freqMHz * 1e6);
  return (4 * Math.max(hTxM, 0.1) * Math.max(hRxM, 0.1)) / lambda;
}

export function pathLossDb(
  distanceM: number,
  freqMHz: number,
  n: number,
  model: PropagationSettings['model'],
  hTxM: number,
  hRxM: number,
): number {
  if (model === 'twoRayBreakpoint') {
    const dbp = breakpointDistanceM(hTxM, hRxM, freqMHz);
    if (distanceM > dbp) return logDistanceDb(dbp, freqMHz, n) + 40 * Math.log10(distanceM / dbp);
  }
  return logDistanceDb(distanceM, freqMHz, n);
}

// ---------------------------------------------------------------------------------------------
// Scene (everything converted to metres once per edit)
// ---------------------------------------------------------------------------------------------

export interface SceneWall {
  id: string;
  floor: number;
  materialId: string;
  a: Vec2;
  b: Vec2;
  lossDb: number;
  thick: boolean;
  materialName: string;
  /** Bounding box for quick rejection. */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface SceneZone {
  id: string;
  floor: number;
  typeId: string;
  name: string;
  poly: Vec2[];
  mode: ZoneLossMode;
  value: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface Scene {
  walls: SceneWall[];
  zones: SceneZone[];
  freqMHz: number;
  prop: PropagationSettings;
  environment: EnvironmentKind;
  /** Effective path-loss exponent (clean vs bulk). */
  n: number;
  ppm: number;
}

function bbox(pts: Vec2[]): { minX: number; maxX: number; minY: number; maxY: number } {
  return {
    minX: Math.min(...pts.map((p) => p.x)),
    maxX: Math.max(...pts.map((p) => p.x)),
    minY: Math.min(...pts.map((p) => p.y)),
    maxY: Math.max(...pts.map((p) => p.y)),
  };
}

export function materialLoss(materials: Material[], id: string): Material {
  return materials.find((m) => m.id === id) ?? { id, name: 'Unknown', lossDb: 5, thick: false, color: '#888' };
}

export function buildScene(project: Project): Scene {
  const ppm = project.pixelsPerMeter ?? 20;
  const m = (p: Vec2): Vec2 => ({ x: p.x / ppm, y: p.y / ppm });
  const walls: SceneWall[] = project.walls
    .filter((w) => !w.draft)
    .map((w) => {
      const mat = materialLoss(project.materials, w.materialId);
      const a = m(w.a);
      const b = m(w.b);
      return { id: w.id, floor: w.floor ?? 0, materialId: w.materialId, a, b, lossDb: w.lossOverrideDb ?? mat.lossDb, thick: mat.thick, materialName: mat.name, ...bbox([a, b]) };
    });
  const zones: SceneZone[] = project.zones
    .filter((z) => z.polygon.length >= 3)
    .map((z) => {
      const t = project.zoneTypes.find((zt) => zt.id === z.typeId);
      const poly = z.polygon.map(m);
      return { id: z.id, floor: z.floor ?? 0, typeId: z.typeId, name: z.name, poly, mode: t?.mode ?? 'perMeter', value: z.valueOverride ?? t?.value ?? 0, ...bbox(poly) };
    });
  const explicit = walls.length + zones.length > 0;
  return {
    walls,
    zones,
    freqMHz: REGIONS[project.regulatory.region].centerFrequencyMHz,
    prop: project.propagation,
    environment: project.environment,
    n: explicit ? project.propagation.exponentClean : project.propagation.exponentBulk,
    ppm,
  };
}

// ---------------------------------------------------------------------------------------------
// Obstacle loss along a ray
// ---------------------------------------------------------------------------------------------

export interface WallCrossing {
  wallId: string;
  materialId: string;
  materialName: string;
  point: Vec2;
  baseLossDb: number;
  grazingDeg: number;
  multiplier: number;
  /** 1 on same-floor links, 0.5 for each storey's walls on inter-floor links. */
  weight: number;
  floor: number;
  lossDb: number;
  capped: boolean;
}

export interface ZoneCrossing {
  zoneId: string;
  typeId: string;
  name: string;
  lengthM: number;
  weight: number;
  floor: number;
  /** Loss before the per-obstacle cap (after floor weighting), dB */
  rawDb: number;
  lossDb: number;
  capped: boolean;
}

export interface ObstacleLoss {
  walls: WallCrossing[];
  zones: ZoneCrossing[];
  rawTotalDb: number;
  totalDb: number;
  diffractionCapped: boolean;
}

/** Grazing multiplier m = min(1/sin θ, cap) — applied to thick walls only. */
export function grazingMultiplier(grazingDeg: number, cap: number): number {
  const s = Math.sin((Math.max(grazingDeg, 0.01) * Math.PI) / 180);
  return Math.min(1 / s, cap);
}

/**
 * Obstacle loss along the 2-D projection p→q.
 * `floors` = the two endpoints' floors: same floor → only that floor's walls/zones (weight 1);
 * different floors → walls/zones on both endpoint floors at weight 0.5 each (the path spends
 * roughly half its horizontal run in each storey). Omit to count everything at weight 1.
 */
export function obstacleLoss(scene: Scene, p: Vec2, q: Vec2, detail = true, floors?: { a: number; b: number }): ObstacleLoss {
  const weightOf = (f: number): number => {
    if (!floors) return 1;
    if (floors.a === floors.b) return f === floors.a ? 1 : 0;
    return f === floors.a || f === floors.b ? 0.5 : 0;
  };
  const { perObstacleCapDb, totalObstacleCapDb, grazingCap } = scene.prop;
  const minX = Math.min(p.x, q.x);
  const maxX = Math.max(p.x, q.x);
  const minY = Math.min(p.y, q.y);
  const maxY = Math.max(p.y, q.y);
  const walls: WallCrossing[] = [];
  const zones: ZoneCrossing[] = [];
  let sum = 0;
  for (const w of scene.walls) {
    const wt = weightOf(w.floor);
    if (!wt) continue;
    if (w.maxX < minX || w.minX > maxX || w.maxY < minY || w.minY > maxY) continue;
    const hit = segmentIntersection(p, q, w.a, w.b);
    if (!hit) continue;
    const g = grazingAngleDeg(p, q, w.a, w.b);
    const mult = w.thick ? grazingMultiplier(g, grazingCap) : 1;
    const raw = w.lossDb * mult * wt;
    const loss = Math.min(raw, perObstacleCapDb);
    sum += loss;
    if (detail) {
      walls.push({
        wallId: w.id,
        materialId: w.materialId,
        materialName: w.materialName,
        point: hit.point,
        baseLossDb: w.lossDb,
        grazingDeg: g,
        multiplier: mult,
        weight: wt,
        floor: w.floor,
        lossDb: loss,
        capped: raw > perObstacleCapDb,
      });
    }
  }
  for (const z of scene.zones) {
    const wt = weightOf(z.floor);
    if (!wt) continue;
    if (z.maxX < minX || z.minX > maxX || z.maxY < minY || z.minY > maxY) continue;
    let raw = 0;
    let lengthM = 0;
    if (z.mode === 'perMeter') {
      lengthM = segmentLengthInPolygon(p, q, z.poly);
      if (lengthM <= 0) continue;
      raw = z.value * lengthM * wt;
    } else {
      if (!segmentTouchesPolygon(p, q, z.poly)) continue;
      lengthM = segmentLengthInPolygon(p, q, z.poly);
      raw = z.value * wt;
    }
    const loss = Math.min(raw, perObstacleCapDb);
    sum += loss;
    if (detail) zones.push({ zoneId: z.id, typeId: z.typeId, name: z.name, lengthM, weight: wt, floor: z.floor, rawDb: raw, lossDb: loss, capped: raw > perObstacleCapDb });
  }
  const total = Math.min(sum, totalObstacleCapDb);
  return { walls, zones, rawTotalDb: sum, totalDb: total, diffractionCapped: sum > totalObstacleCapDb };
}

// ---------------------------------------------------------------------------------------------
// Link budget
// ---------------------------------------------------------------------------------------------

export interface Endpoint {
  /** metres */
  pos: Vec2;
  heightM: number;
  floor: number;
  headingDeg: number;
  downtiltDeg: number;
  gain: GainFn;
  txPowerDbm: number;
  /** cable + connector + Touchstone mismatch/insertion, dB */
  feedLossDb: number;
  bodyLossDb: number;
  noiseFigureDb: number;
}

export function endpointFromDevice(d: Device, profile: DeviceProfile, ppm: number): Endpoint {
  return {
    pos: { x: d.pos.x / ppm, y: d.pos.y / ppm },
    heightM: d.heightM,
    floor: d.floor,
    headingDeg: d.headingDeg,
    downtiltDeg: d.downtiltDeg,
    gain: compilePattern(profile.pattern),
    txPowerDbm: d.txPowerDbm ?? profile.txPowerDbm,
    feedLossDb: profile.cableLossDb + fileLossDb(profile.file),
    bodyLossDb: d.role === 'node' ? profile.bodyLossDb : 0,
    noiseFigureDb: profile.noiseFigureDb,
  };
}

export interface DirectionBudget {
  txPowerDbm: number;
  txGainDbi: number;
  txFeedLossDb: number;
  eirpDbm: number;
  rxGainDbi: number;
  rxFeedLossDb: number;
  rssiDbm: number;
  noiseFloorDbm: number;
  snrDb: number;
  sensitivityDbm: number;
  marginDb: number;
  minSf: SpreadingFactor | null;
}

export interface LinkResult {
  distance2dM: number;
  distance3dM: number;
  bearingGwToNodeDeg: number;
  elevationGwToNodeDeg: number;
  gwGainDbi: number;
  nodeGainDbi: number;
  pathLossDb: number;
  exponent: number;
  obstacles: ObstacleLoss;
  slabs: number;
  slabLossDb: number;
  uplink: DirectionBudget;
  downlink: DirectionBudget;
  weaker: 'uplink' | 'downlink';
  sf: SpreadingFactor;
  toaMs: number;
}

function direction(
  txP: number,
  txG: number,
  txL: number,
  rxG: number,
  rxL: number,
  totalLoss: number,
  sf: SpreadingFactor,
  bw: BandwidthKHz,
  nf: number,
  fade: number,
  sfMin: SpreadingFactor,
  sfMax: SpreadingFactor,
): DirectionBudget {
  const eirp = txP + txG - txL;
  const rssi = eirp - totalLoss + rxG - rxL;
  const nfl = noiseFloorDbm(bw, nf);
  const sens = sensitivityDbm(sf, bw, nf);
  return {
    txPowerDbm: txP,
    txGainDbi: txG,
    txFeedLossDb: txL,
    eirpDbm: eirp,
    rxGainDbi: rxG,
    rxFeedLossDb: rxL,
    rssiDbm: rssi,
    noiseFloorDbm: nfl,
    snrDb: rssi - nfl,
    sensitivityDbm: sens,
    marginDb: rssi - sens,
    minSf: minViableSf(rssi, bw, nf, fade, sfMin, sfMax),
  };
}

export function computeLink(scene: Scene, gw: Endpoint, node: Endpoint, phy: PhySettings, sf: SpreadingFactor, detail = true): LinkResult {
  const d2 = dist(gw.pos, node.pos);
  const zGw = gw.floor * scene.prop.floorHeightM + gw.heightM;
  const zNode = node.floor * scene.prop.floorHeightM + node.heightM;
  const dz = zNode - zGw;
  const d3 = Math.hypot(d2, dz);
  const brg = d2 < 1e-6 ? 0 : bearingDeg(gw.pos, node.pos);
  const el = rad2deg(Math.atan2(dz, Math.max(d2, 1e-6)));
  const gGw = gw.gain(wrap180(brg - gw.headingDeg), el + gw.downtiltDeg);
  const gNode = node.gain(wrap180(brg + 180 - node.headingDeg), -el + node.downtiltDeg);
  const pl = pathLossDb(d3, scene.freqMHz, scene.n, scene.prop.model, Math.max(zGw, 0.5), Math.max(zNode, 0.5));
  const obs = obstacleLoss(scene, gw.pos, node.pos, detail, { a: gw.floor, b: node.floor });
  const slabs = Math.abs(gw.floor - node.floor);
  const slabLoss = slabs * scene.prop.slabLossDb;
  const total = pl + obs.totalDb + slabLoss + (scene.prop.calibrationOffsetDb ?? 0);
  const nodeRxLoss = node.feedLossDb + node.bodyLossDb;
  const { bandwidthKHz: bw, fadeMarginDb: fade, sfMin, sfMax } = phy;
  const uplink = direction(node.txPowerDbm, gNode, nodeRxLoss, gGw, gw.feedLossDb, total, sf, bw, gw.noiseFigureDb, fade, sfMin, sfMax);
  const downlink = direction(gw.txPowerDbm, gGw, gw.feedLossDb, gNode, nodeRxLoss, total, sf, bw, node.noiseFigureDb, fade, sfMin, sfMax);
  const toa = timeOnAir({
    sf,
    bwKHz: bw,
    codingRate: phy.codingRate,
    payloadBytes: phy.payloadBytes,
    preambleSymbols: phy.preambleSymbols,
    explicitHeader: phy.explicitHeader,
    crc: phy.crc,
  }).totalMs;
  return {
    distance2dM: d2,
    distance3dM: d3,
    bearingGwToNodeDeg: brg,
    elevationGwToNodeDeg: el,
    gwGainDbi: gGw,
    nodeGainDbi: gNode,
    pathLossDb: pl,
    exponent: scene.n,
    obstacles: obs,
    slabs,
    slabLossDb: slabLoss,
    uplink,
    downlink,
    weaker: uplink.marginDb <= downlink.marginDb ? 'uplink' : 'downlink',
    sf,
    toaMs: toa,
  };
}

/** Best gateway for a node (max uplink margin). */
export function bestLink(
  scene: Scene,
  gateways: Array<{ device: Device; ep: Endpoint }>,
  node: Endpoint,
  phy: PhySettings,
  sf: SpreadingFactor,
): { gatewayId: string; link: LinkResult } | null {
  let best: { gatewayId: string; link: LinkResult } | null = null;
  for (const g of gateways) {
    const link = computeLink(scene, g.ep, node, phy, sf);
    if (!best || link.uplink.marginDb > best.link.uplink.marginDb) best = { gatewayId: g.device.id, link };
  }
  return best;
}
