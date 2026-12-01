import { describe, expect, it } from 'vitest';
import { bearingDeg, grazingAngleDeg, pointInPolygon, segmentIntersection, segmentLengthInPolygon, snapAngle } from '../src/lib/geometry';
import { minViableSf, noiseFloorDbm, sensitivityDbm, timeOnAir } from '../src/lib/lora';
import { checkCompliance, eirpDbm, erpFromEirp } from '../src/lib/regulatory';
import { fsplDb, grazingMultiplier, logDistanceDb, obstacleLoss, computeLink, buildScene, type Endpoint } from '../src/lib/propagation';
import { gainAt, compilePattern, interpCircular, parseMsi, parsePatternCsv, parsePatternJson, parseTouchstoneFile, patternFromScalar, AntennaParseError } from '../src/lib/antenna';
import { newProject } from '../src/lib/defaults';
import { detectWalls } from '../src/lib/wallDetect';
import { maxAllowablePathLoss, rangeForBudget, optimizeGateways, effectiveRange } from '../src/lib/optimizer';
import { builtInProfiles } from '../src/lib/defaults';
import type { AntennaPattern, Project } from '../src/lib/types';

// ------------------------------------------------------------------ ray–wall geometry
describe('ray–wall intersection', () => {
  it('finds a perpendicular crossing at the right point', () => {
    const h = segmentIntersection({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: -1 }, { x: 5, y: 1 });
    expect(h).not.toBeNull();
    expect(h!.t).toBeCloseTo(0.5);
    expect(h!.point.x).toBeCloseTo(5);
  });
  it('returns null for parallel and non-crossing segments', () => {
    expect(segmentIntersection({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }, { x: 10, y: 1 })).toBeNull();
    expect(segmentIntersection({ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 5, y: -1 }, { x: 5, y: 1 })).toBeNull();
  });
  it('computes grazing angle (90° perpendicular, 30° shallow)', () => {
    expect(grazingAngleDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: -1 }, { x: 5, y: 1 })).toBeCloseTo(90);
    const g = grazingAngleDeg({ x: 0, y: 0 }, { x: Math.cos(Math.PI / 6), y: Math.sin(Math.PI / 6) }, { x: -5, y: 0.2 }, { x: 5, y: 0.2 });
    expect(g).toBeCloseTo(30, 5);
  });
  it('measures path length inside a (concave) polygon', () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(segmentLengthInPolygon({ x: -5, y: 5 }, { x: 15, y: 5 }, sq)).toBeCloseTo(10);
    expect(segmentLengthInPolygon({ x: 5, y: 5 }, { x: 15, y: 5 }, sq)).toBeCloseTo(5);
    const U = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 7, y: 10 }, { x: 7, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 10 }, { x: 0, y: 10 }];
    expect(segmentLengthInPolygon({ x: -1, y: 6 }, { x: 11, y: 6 }, U)).toBeCloseTo(6);
    expect(pointInPolygon({ x: 5, y: 6 }, U)).toBe(false);
  });
  it('compass bearings and 45° snapping', () => {
    expect(bearingDeg({ x: 0, y: 0 }, { x: 0, y: -1 })).toBeCloseTo(0);
    expect(bearingDeg({ x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(90);
    expect(bearingDeg({ x: 0, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(180);
    const s = snapAngle({ x: 0, y: 0 }, { x: 10, y: 1 }, 45);
    expect(s.y).toBeCloseTo(0, 5);
  });
});

// ------------------------------------------------------------------ LoRa PHY
describe('LoRa PHY', () => {
  it('noise floor and sensitivity (SF12/125 kHz, NF 6 dB ≈ −137 dBm)', () => {
    expect(noiseFloorDbm(125, 6)).toBeCloseTo(-117.03, 1);
    expect(sensitivityDbm(12, 125, 6)).toBeCloseTo(-137.03, 1);
    expect(sensitivityDbm(7, 125, 6)).toBeCloseTo(-124.53, 1);
  });
  it('rejects out-of-range SF / BW', () => {
    expect(() => sensitivityDbm(13 as never, 125, 6)).toThrow();
    expect(() => sensitivityDbm(7, 300 as never, 6)).toThrow();
  });
  it('Time-on-Air matches Semtech calculator', () => {
    // SF7/125, CR4/5, 20 B, 8 preamble, explicit header, CRC → 56.58 ms
    expect(timeOnAir({ sf: 7, bwKHz: 125, codingRate: 1, payloadBytes: 20 }).totalMs).toBeCloseTo(56.58, 1);
    // SF12/125, CR4/5, 20 B (LDRO on) → 1318.9 ms
    expect(timeOnAir({ sf: 12, bwKHz: 125, codingRate: 1, payloadBytes: 20 }).totalMs).toBeCloseTo(1318.9, 0);
  });
  it('min viable SF picks the lowest SF meeting the fade margin', () => {
    // NF 6 → S(SF7) = −124.5, S(SF9) = −129.5. RSSI −115 with 12 dB fade: SF9 margin 14.5 ✓, SF8 margin 12.0 ✓ → SF8
    expect(minViableSf(-115, 125, 6, 12)).toBe(8);
    expect(minViableSf(-140, 125, 6, 12)).toBeNull();
  });
});

// ------------------------------------------------------------------ Regulatory
describe('ERP / EIRP compliance', () => {
  it('converts EIRP → ERP with 2.15 dB', () => {
    expect(eirpDbm(27, 3, 1)).toBe(29);
    expect(erpFromEirp(29.15)).toBeCloseTo(27);
  });
  it('IN865 tracking category: 500 mW ERP limit', () => {
    const ok = checkCompliance('IN865', 'in-tracking', { txPowerDbm: 27, antennaPeakGainDbi: 2.15, cableLossDb: 0, role: 'gateway' });
    expect(ok.erpDbm).toBeCloseTo(27);
    expect(ok.compliant).toBe(true);
    const bad = checkCompliance('IN865', 'in-tracking', { txPowerDbm: 27, antennaPeakGainDbi: 6, cableLossDb: 1, role: 'gateway' });
    expect(bad.compliant).toBe(false);
    expect(bad.headroomDb).toBeCloseTo(27 - (32 - 2.15));
    expect(bad.maxTxPowerDbm).toBeCloseTo(27 + bad.headroomDb);
  });
  it('IN865 non-specific category: 25 mW ERP and 1 % duty cycle', () => {
    const r = checkCompliance('IN865', 'in-nonspecific', { txPowerDbm: 14, antennaPeakGainDbi: 2.15, cableLossDb: 0, role: 'node', toaMs: 1319, packetsPerHour: 30 });
    expect(r.headroomDb).toBeCloseTo(0);
    expect(r.warnings.some((w) => w.includes('Duty cycle'))).toBe(true); // 1.1 % > 1 %
  });
  it('end-device duty cycle 2.5 % in tracking category', () => {
    const r = checkCompliance('IN865', 'in-tracking', { txPowerDbm: 14, antennaPeakGainDbi: 0, cableLossDb: 0, role: 'node', toaMs: 1319, packetsPerHour: 60 });
    expect(r.dutyCycleUsed!).toBeCloseTo(0.02198, 4);
    expect(r.compliant).toBe(true);
  });
  it('US915 conducted + EIRP limits and dwell time', () => {
    const r = checkCompliance('US915', 'us-fhss', { txPowerDbm: 31, antennaPeakGainDbi: 6, cableLossDb: 0, role: 'gateway', toaMs: 600, packetsPerHour: 1 });
    expect(r.compliant).toBe(false);
    expect(r.warnings.length).toBe(3);
  });
});

// ------------------------------------------------------------------ Antenna gain lookup
describe('antenna gain lookup', () => {
  const sector: AntennaPattern = { peakGainDbi: 9, azimuth: [[0, 0], [90, -10], [180, -25], [270, -10]], elevation: [[-90, -20], [0, 0], [90, -20]] };
  it('interpolates circularly across 360°', () => {
    expect(interpCircular(sector.azimuth!, 45)).toBeCloseTo(-5);
    expect(interpCircular(sector.azimuth!, 315)).toBeCloseTo(-5);
    expect(interpCircular(sector.azimuth!, -45)).toBeCloseTo(-5);
    expect(interpCircular([[10, -1], [350, -3]], 0)).toBeCloseTo(-2);
  });
  it('G(az, el) = peak + A(az) + E(el)', () => {
    expect(gainAt(sector, 0, 0)).toBeCloseTo(9);
    expect(gainAt(sector, 90, 0)).toBeCloseTo(-1);
    expect(gainAt(sector, 0, 45)).toBeCloseTo(-1);
    expect(gainAt(sector, 180, 90)).toBeCloseTo(9 - 40); // floor at −40 dB
  });
  it('compiled LUT matches direct lookup', () => {
    const f = compilePattern(sector);
    for (const [a, e] of [[12.3, -7.7], [200, 30], [359.5, 0], [-30, -89]]) expect(f(a, e)).toBeCloseTo(gainAt(sector, a, e), 1);
  });
  it('scalar fallback gives −3 dB at half beamwidth', () => {
    const p = patternFromScalar({ peakGainDbi: 9, azBeamwidthDeg: 60, elBeamwidthDeg: 30 });
    expect(gainAt(p, 30, 0)).toBeCloseTo(6, 0);
    expect(gainAt(p, 0, 15)).toBeCloseTo(6, 0);
  });
  it('parses CSV (plane, angle, dBi) and normalises to peak', () => {
    const r = parsePatternCsv('plane,angle,gain_dbi\naz,0,8\naz,90,2\naz,180,-12\naz,270,2\nel,0,8\nel,30,5');
    expect(r.pattern.peakGainDbi).toBe(8);
    expect(gainAt(r.pattern, 90, 0)).toBeCloseTo(2);
    expect(gainAt(r.pattern, 0, 30)).toBeCloseTo(5);
  });
  it('parses JSON 2-D grid with bilinear interpolation', () => {
    const j = JSON.stringify({ peakGainDbi: 5, units: 'dB', grid: { az: [0, 90, 180, 270], el: [-30, 0, 30], gain: [[-6, -9, -20, -9], [0, -3, -15, -3], [-6, -9, -20, -9]] } });
    const r = parsePatternJson(j);
    expect(gainAt(r.pattern, 45, 0)).toBeCloseTo(3.5);
    expect(gainAt(r.pattern, 0, 15)).toBeCloseTo(2);
  });
  it('parses .msi with dBd gain and vertical angle convention', () => {
    const lines = ['NAME T', 'GAIN 3.85 dBd', 'HORIZONTAL 4', '0 0', '90 3', '180 20', '270 3', 'VERTICAL 4', '0 0', '90 15', '180 0', '270 15'];
    const r = parseMsi(lines.join('\n'));
    expect(r.pattern.peakGainDbi).toBeCloseTo(6);
    expect(gainAt(r.pattern, 90, 0)).toBeCloseTo(3);
    expect(gainAt(r.pattern, 0, -90)).toBeCloseTo(-9); // 90° MSI = straight down
  });
  it('parses Touchstone .s1p and derives return/mismatch loss', () => {
    const r = parseTouchstoneFile('# MHz S DB R 50\n860 -10 0\n870 -10 0', 'a.s1p', 866);
    expect(r.info.returnLossDb).toBeCloseTo(10);
    expect(r.info.vswr).toBeCloseTo(1.925, 2);
    expect(r.info.mismatchLossDb).toBeCloseTo(0.458, 2);
  });
  it('rejects malformed antenna files', () => {
    expect(() => parsePatternCsv('foo,bar\n1,2')).toThrow(AntennaParseError);
    expect(() => parsePatternJson('{bad json')).toThrow(AntennaParseError);
    expect(() => parseTouchstoneFile('860 1 2', 'x.s1p', 866)).toThrow(AntennaParseError);
  });
});

// ------------------------------------------------------------------ Propagation & link budget
function project(walls: Project['walls'] = []): Project {
  const p = newProject('indoor');
  p.pixelsPerMeter = 1; // 1 px = 1 m for easy maths
  p.image = { src: '', width: 200, height: 100, fileName: 't' };
  p.walls = walls;
  return p;
}
const iso = compilePattern({ peakGainDbi: 0 });
const ep = (x: number, y: number, tx = 14): Endpoint => ({ pos: { x, y }, heightM: 1.5, floor: 0, headingDeg: 0, downtiltDeg: 0, gain: iso, txPowerDbm: tx, feedLossDb: 0, bodyLossDb: 0, noiseFigureDb: 6 });

describe('path loss and wall engine', () => {
  it('FSPL at 866 MHz, 1 m ≈ 31.2 dB; log-distance n=2 equals FSPL', () => {
    expect(fsplDb(1, 866)).toBeCloseTo(31.2, 1);
    expect(logDistanceDb(100, 866, 2)).toBeCloseTo(fsplDb(100, 866), 6);
    expect(logDistanceDb(100, 866, 3) - logDistanceDb(10, 866, 3)).toBeCloseTo(30);
  });
  it('uses the clean exponent when walls are explicit, bulk otherwise', () => {
    expect(buildScene(project()).n).toBe(3.0);
    expect(buildScene(project([{ id: 'w', a: { x: 50, y: 0 }, b: { x: 50, y: 100 }, materialId: 'drywall' }])).n).toBe(2.1);
  });
  it('grazing multiplier is 1/sin θ capped', () => {
    expect(grazingMultiplier(90, 2)).toBeCloseTo(1);
    expect(grazingMultiplier(45, 2)).toBeCloseTo(Math.SQRT2);
    expect(grazingMultiplier(10, 2)).toBe(2);
  });
  it('applies grazing only to thick walls and caps per obstacle / total', () => {
    const s = buildScene(project([
      { id: 'c', a: { x: 50, y: 0 }, b: { x: 50, y: 100 }, materialId: 'concrete' },
      { id: 'g', a: { x: 60, y: 0 }, b: { x: 60, y: 100 }, materialId: 'glass' },
    ]));
    const perp = obstacleLoss(s, { x: 0, y: 50 }, { x: 100, y: 50 });
    expect(perp.totalDb).toBeCloseTo(12 + 2.5);
    // shallow ray (≈ 11° to the walls)
    const shallow = obstacleLoss(s, { x: 40, y: 0 }, { x: 70, y: 100 });
    const c = shallow.walls.find((w) => w.wallId === 'c')!;
    const g = shallow.walls.find((w) => w.wallId === 'g')!;
    expect(c.multiplier).toBe(2);
    expect(c.lossDb).toBe(24);
    expect(g.multiplier).toBe(1);
    // many reinforced walls → total capped at 60 dB
    const many = buildScene(project(Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, a: { x: 20 + i * 10, y: 0 }, b: { x: 20 + i * 10, y: 100 }, materialId: 'reinforced' }))));
    const o = obstacleLoss(many, { x: 0, y: 50 }, { x: 100, y: 50 });
    expect(o.rawTotalDb).toBeCloseTo(108);
    expect(o.totalDb).toBe(60);
    expect(o.diffractionCapped).toBe(true);
  });
  it('per-metre zone loss accumulates over the length inside the zone', () => {
    const p = project();
    p.zones = [{ id: 'z', name: 'Racks', typeId: 'racking', polygon: [{ x: 40, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 100 }, { x: 40, y: 100 }] }];
    const o = obstacleLoss(buildScene(p), { x: 0, y: 50 }, { x: 100, y: 50 });
    expect(o.zones[0].lengthM).toBeCloseTo(20);
    expect(o.totalDb).toBeCloseTo(16);
  });
});

describe('uplink / downlink link budget', () => {
  it('computes RSSI, margin and identifies the weaker uplink', () => {
    const p = project([{ id: 'w', a: { x: 50, y: 0 }, b: { x: 50, y: 100 }, materialId: 'brick' }]);
    const s = buildScene(p);
    const gw = ep(0, 50, 27);
    const node = ep(100, 50, 14);
    const l = computeLink(s, gw, node, p.phy, 10);
    const pl = logDistanceDb(100, 866, 2.1);
    expect(l.pathLossDb).toBeCloseTo(pl, 6);
    expect(l.obstacles.totalDb).toBeCloseTo(7);
    expect(l.uplink.rssiDbm).toBeCloseTo(14 - pl - 7, 6);
    expect(l.downlink.rssiDbm).toBeCloseTo(27 - pl - 7, 6);
    expect(l.uplink.marginDb).toBeCloseTo(l.uplink.rssiDbm - sensitivityDbm(10, 125, 6), 6);
    expect(l.weaker).toBe('uplink');
  });
  it('applies direction-specific antenna gain on both ends', () => {
    const p = project();
    const s = buildScene(p);
    const sector = compilePattern(patternFromScalar({ peakGainDbi: 9, azBeamwidthDeg: 60, elBeamwidthDeg: 360 }));
    const gw: Endpoint = { ...ep(0, 50, 20), gain: sector, headingDeg: 90, heightM: 1.5 };
    const facing = computeLink(s, gw, ep(100, 50), p.phy, 9);
    const away = computeLink(s, { ...gw, headingDeg: 270 }, ep(100, 50), p.phy, 9);
    expect(facing.gwGainDbi).toBeCloseTo(9, 0);
    expect(facing.uplink.rssiDbm - away.uplink.rssiDbm).toBeCloseTo(25, 0); // front-to-back
  });
  it('adds floor-slab loss', () => {
    const p = project();
    const s = buildScene(p);
    const a = computeLink(s, ep(0, 50), ep(30, 50), p.phy, 9);
    const b = computeLink(s, ep(0, 50), { ...ep(30, 50), floor: 1 }, p.phy, 9);
    expect(b.slabLossDb).toBe(15);
    expect(a.uplink.rssiDbm - b.uplink.rssiDbm).toBeGreaterThan(15);
  });
});

// ------------------------------------------------------------------ Wall detection & optimizer
describe('draft wall detection', () => {
  it('detects a thick horizontal and vertical line', () => {
    const w = 200;
    const h = 100;
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    const ink = (x: number, y: number) => data.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
    for (let y = 48; y < 53; y++) for (let x = 20; x < 180; x++) ink(x, y);
    for (let x = 98; x < 102; x++) for (let y = 5; y < 95; y++) ink(x, y);
    const walls = detectWalls({ width: w, height: h, data });
    const horiz = walls.filter((s) => Math.abs(s.a.y - s.b.y) < 1);
    const vert = walls.filter((s) => Math.abs(s.a.x - s.b.x) < 1);
    expect(horiz.some((s) => Math.abs(s.a.y - 50) < 1.5 && Math.abs(s.b.x - s.a.x) > 140)).toBe(true);
    expect(vert.some((s) => Math.abs(s.a.x - 99.5) < 1.5 && Math.abs(s.b.y - s.a.y) > 80)).toBe(true);
  });
});

describe('gateway optimizer & range budget', () => {
  it('MAPL and clear-path range are consistent', () => {
    const m = maxAllowablePathLoss(ep(0, 0, 20), ep(0, 0, 14), 12, 125, 10);
    expect(m.limiting).toBe('uplink');
    expect(m.ulDb).toBeCloseTo(14 + 137.03 - 10, 1);
    const r = rangeForBudget(m.ulDb, 866, 2.1);
    expect(logDistanceDb(r, 866, 2.1)).toBeCloseTo(m.ulDb, 1);
  });
  it('places enough gateways to satisfy redundancy 2', () => {
    const p = project([{ id: 'w', a: { x: 100, y: 0 }, b: { x: 100, y: 100 }, materialId: 'reinforced' }]);
    p.devices = [
      { id: 'n1', name: 'N1', role: 'node', pos: { x: 20, y: 50 }, heightM: 1.5, floor: 0, headingDeg: 0, downtiltDeg: 0, profileId: 'generic-node-iso', sf: 7 },
      { id: 'n2', name: 'N2', role: 'node', pos: { x: 180, y: 50 }, heightM: 1.5, floor: 0, headingDeg: 0, downtiltDeg: 0, profileId: 'generic-node-iso', sf: 7 },
    ];
    const res = optimizeGateways(p, builtInProfiles(), { gatewayProfileId: 'nrf-gw8-omni', gatewayHeightM: 4, redundancy: 2, gatewayCount: null, maxGateways: 4, candidateSpacingM: 10, keepExisting: false, areaWeight: 0.2 });
    expect(res.nodesMeetingRedundancy).toBe(2);
    expect(res.positions.length).toBeGreaterThanOrEqual(2);
    // gateways respect the default min separation (max(10 m, 20 % of diagonal) ≈ 44.7 m)
    for (let i = 0; i < res.positions.length; i++)
      for (let j = i + 1; j < res.positions.length; j++)
        expect(Math.hypot(res.positions[i].x - res.positions[j].x, res.positions[i].y - res.positions[j].y)).toBeGreaterThanOrEqual(44.7);
  });
  it('effective range is shortened by a heavy wall in that direction', () => {
    const p = project([{ id: 'w', a: { x: 60, y: 0 }, b: { x: 60, y: 100 }, materialId: 'reinforced' }]);
    p.phy = { ...p.phy, planningSf: 7, fadeMarginDb: 60 };
    const r = effectiveRange(buildScene(p), ep(50, 50, 14), ep(0, 0, 14), p, 1);
    const east = r.rays.find((x) => x.bearingDeg === 90)!;
    const west = r.rays.find((x) => x.bearingDeg === 270)!;
    expect(east.reachM).toBeLessThan(west.reachM + 1e-9);
    expect(r.minM).toBeLessThanOrEqual(east.reachM);
    expect(east.hitEdge).toBe(false);
  });
});

// ------------------------------------------------------------------ detection post-processing
import { joinCorners, assignMaterials } from '../src/lib/wallDetect';

function blankImage(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  const ink = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
  };
  return { img: { width: w, height: h, data }, ink };
}

describe('draft wall post-processing', () => {
  it('joins an L-corner onto the perpendicular centreline (no overshoot)', () => {
    const out = joinCorners(
      [
        { a: { x: 10, y: 50 }, b: { x: 104, y: 50 }, thicknessPx: 8 }, // overshoots vertical at x=100 by 4
        { a: { x: 100, y: 54 }, b: { x: 100, y: 150 }, thicknessPx: 8 }, // stops 4 px short of the corner
      ],
      8,
    );
    expect(out[0].b.x).toBe(100);
    expect(Math.min(out[1].a.y, out[1].b.y)).toBe(50);
  });
  it('drops free-floating short strokes (text) but keeps connected stubs', () => {
    const { img, ink } = blankImage(400, 300);
    ink(20, 20, 380, 28); // long top wall
    ink(20, 20, 28, 280); // long left wall
    ink(200, 24, 206, 60); // short stub hanging off the top wall (door jamb)
    ink(300, 150, 305, 180); // isolated letter stem
    const walls = detectWalls(img);
    const vertical = walls.filter((s) => Math.abs(s.a.x - s.b.x) < 1);
    expect(vertical.some((s) => Math.abs(s.a.x - 202.5) < 2)).toBe(true);
    expect(vertical.some((s) => Math.abs(s.a.x - 302) < 3)).toBe(false);
  });
  it('labels envelope walls exterior and enclosed partitions interior', () => {
    const box = [
      { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thicknessPx: 8 },
      { a: { x: 100, y: 0 }, b: { x: 100, y: 100 }, thicknessPx: 8 },
      { a: { x: 0, y: 100 }, b: { x: 100, y: 100 }, thicknessPx: 8 },
      { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, thicknessPx: 8 },
      { a: { x: 50, y: 0 }, b: { x: 50, y: 100 }, thicknessPx: 8 }, // interior partition
    ];
    expect(assignMaterials(box)).toEqual(['brick', 'brick', 'brick', 'brick', 'drywall']);
  });
});

describe('text rejection', () => {
  it('drops an "L"-shaped glyph that touches nothing but itself', () => {
    const { img, ink } = blankImage(400, 300);
    ink(20, 20, 380, 28);
    ink(20, 20, 28, 280);
    ink(300, 150, 305, 185); // L stem
    ink(300, 180, 330, 185); // L foot
    const walls = detectWalls(img);
    expect(walls.some((s) => Math.min(s.a.x, s.b.x) >= 295)).toBe(false);
    expect(walls.length).toBeGreaterThanOrEqual(2);
  });
});

import { parseLength } from '../src/lib/validation';
describe('scale length parsing', () => {
  const m = (s: string, u: 'm' | 'ft' = 'm') => {
    const r = parseLength(s, u);
    return 'meters' in r ? r.meters : NaN;
  };
  it('reads metric, imperial and plan notation', () => {
    expect(m('5.9')).toBeCloseTo(5.9);
    expect(m('590 cm')).toBeCloseTo(5.9);
    expect(m(`19'4"`)).toBeCloseTo(5.8928, 3);
    expect(m('19/4')).toBeCloseTo(5.8928, 3);
    expect(m('19 ft 4 in')).toBeCloseTo(5.8928, 3);
    expect(m('12', 'ft')).toBeCloseTo(3.6576, 3);
    expect(m('36"')).toBeCloseTo(0.9144, 3);
  });
  it('rejects junk, zero and bad inches', () => {
    expect('error' in parseLength('abc')).toBe(true);
    expect('error' in parseLength('0')).toBe(true);
    expect('error' in parseLength('19/14')).toBe(true);
  });
});

describe('diagonal wall detection', () => {
  it('finds a thick 45° chamfer wall and joins it to the box', () => {
    const { img, ink } = blankImage(400, 400);
    ink(40, 40, 360, 48); // top
    ink(40, 40, 48, 360); // left
    ink(40, 352, 360, 360); // bottom
    ink(352, 40, 360, 360); // right
    // diagonal from (100,300) to (300,100), ~8 px thick
    for (let t = 0; t <= 200; t += 0.5) {
      const cx = 100 + t;
      const cy = 300 - t;
      for (let k = -4; k <= 4; k += 0.5) {
        const x = Math.round(cx + k * 0.7071);
        const y = Math.round(cy + k * 0.7071);
        img.data.fill(0, (y * 400 + x) * 4, (y * 400 + x) * 4 + 3);
      }
    }
    ink(100, 300, 108, 352); // connect diagonal to bottom wall so it is anchored
    const walls = detectWalls(img);
    const diag = walls.filter((s) => Math.abs(s.a.x - s.b.x) > 1 && Math.abs(s.a.y - s.b.y) > 1);
    expect(diag.length).toBe(1);
    const d = diag[0];
    const ang = (Math.atan2(d.b.y - d.a.y, d.b.x - d.a.x) * 180) / Math.PI;
    const lineAng = ((ang % 180) + 180) % 180; // direction-independent: this line runs at 135°
    expect(Math.abs(lineAng - 135)).toBeLessThan(3);
    expect(Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y)).toBeGreaterThan(240);
    expect(d.thicknessPx).toBeGreaterThanOrEqual(6);
  });
  it('ignores thin diagonal hairlines (door swings, hatching)', () => {
    const { img, ink } = blankImage(400, 400);
    ink(40, 40, 360, 48);
    ink(40, 40, 48, 360);
    for (let t = 0; t <= 200; t++) img.data.fill(0, ((300 - t) * 400 + 100 + t) * 4, ((300 - t) * 400 + 100 + t) * 4 + 3);
    const walls = detectWalls(img);
    expect(walls.some((s) => Math.abs(s.a.x - s.b.x) > 1 && Math.abs(s.a.y - s.b.y) > 1)).toBe(false);
  });
});
