import { describe, expect, it } from 'vitest';
import { newProject, builtInProfiles } from '../src/lib/defaults';
import { buildScene, obstacleLoss, computeLink, type Endpoint } from '../src/lib/propagation';
import { compilePattern } from '../src/lib/antenna';
import { sampleWarehouse } from '../src/lib/sample';
import { applyFit, fitCalibration, parseSurveyCsv, residuals, stats, syntheticSurvey } from '../src/lib/measurements';
import type { Project } from '../src/lib/types';

function proj(): Project {
  const p = newProject('indoor');
  p.pixelsPerMeter = 1;
  p.image = { src: '', width: 200, height: 100, fileName: 't' };
  p.walls = [
    { id: 'g', a: { x: 50, y: 0 }, b: { x: 50, y: 100 }, materialId: 'concrete', floor: 0 },
    { id: 'u', a: { x: 60, y: 0 }, b: { x: 60, y: 100 }, materialId: 'concrete', floor: 1 },
  ];
  return p;
}
const iso = compilePattern({ peakGainDbi: 0 });
const ep = (x: number, floor = 0): Endpoint => ({ pos: { x, y: 50 }, heightM: 1.5, floor, headingDeg: 0, downtiltDeg: 0, gain: iso, txPowerDbm: 14, feedLossDb: 0, bodyLossDb: 0, noiseFigureDb: 6 });

describe('multi-floor wall attribution', () => {
  it('same-floor links only see that floor’s walls', () => {
    const s = buildScene(proj());
    expect(obstacleLoss(s, { x: 0, y: 50 }, { x: 100, y: 50 }, true, { a: 0, b: 0 }).totalDb).toBeCloseTo(12);
    expect(obstacleLoss(s, { x: 0, y: 50 }, { x: 100, y: 50 }, true, { a: 1, b: 1 }).totalDb).toBeCloseTo(12);
    const one = obstacleLoss(s, { x: 0, y: 50 }, { x: 100, y: 50 }, true, { a: 0, b: 0 });
    expect(one.walls.map((w) => w.wallId)).toEqual(['g']);
  });
  it('inter-floor links see both storeys at half weight, plus slab loss', () => {
    const p = proj();
    const s = buildScene(p);
    const o = obstacleLoss(s, { x: 0, y: 50 }, { x: 100, y: 50 }, true, { a: 0, b: 1 });
    expect(o.walls.length).toBe(2);
    expect(o.totalDb).toBeCloseTo(12);
    const l = computeLink(s, ep(0, 0), ep(100, 1), p.phy, 9);
    expect(l.slabLossDb).toBe(15);
    expect(l.obstacles.walls.every((w) => w.weight === 0.5)).toBe(true);
  });
});

describe('survey import', () => {
  const p = sampleWarehouse();
  it('parses metres / pixels, gateways by name, directions and rejects bad rows', () => {
    const csv = ['x,y,rssi,gateway,direction,floor', '10,10,-80,Gateway 1,ul,0', '20,5,-95,,dl,', 'a,1,-50', '500,1,-70', '10,10,-300'].join('\n');
    const r = parseSurveyCsv(csv, p);
    expect(r.points.length).toBe(2);
    expect(r.points[0].pos).toEqual({ x: 100, y: 100 });
    expect(r.points[0].gatewayId).toBe('gw1');
    expect(r.points[1].direction).toBe('downlink');
    expect(r.warnings.length).toBe(3);
    const px = parseSurveyCsv('x_px,y_px,rssi_dbm\n100,100,-80', p);
    expect(px.points[0].pos).toEqual({ x: 100, y: 100 });
    expect(() => parseSurveyCsv('x,y\n1,2', p)).toThrow();
  });
});

describe('calibration fit', () => {
  it('recovers a building that is lossier than the model', () => {
    const p = sampleWarehouse();
    const profiles = builtInProfiles();
    const truth = { exponent: 2.35, offsetDb: 2, materialScale: { concrete: 1.3, brick: 1.4 }, zoneScale: { racking: 1.6 } };
    const pts = syntheticSurvey(p, profiles, truth, 80, 1.0, 11);
    expect(pts.length).toBeGreaterThan(50);
    const before = stats(residuals(p, profiles, pts));
    const fit = fitCalibration(p, profiles, pts);
    expect(fit.before.rmseDb).toBeCloseTo(before.rmseDb, 6);
    expect(fit.after.rmseDb).toBeLessThan(fit.before.rmseDb / 2);
    expect(fit.after.rmseDb).toBeLessThan(2);
    expect(fit.params.zoneScale.racking).toBeGreaterThan(1.25);
    // applying the fit to the project reproduces the fitted residuals
    const after = stats(residuals(applyFit(p, fit.params), profiles, pts));
    expect(after.rmseDb).toBeCloseTo(fit.after.rmseDb, 0);
  });
  it('needs at least 3 readings', () => {
    expect(() => fitCalibration(sampleWarehouse(), builtInProfiles(), [])).toThrow();
  });
});
