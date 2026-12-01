/**
 * Site-survey import and model calibration.
 *
 * Fit model (per reading i, direction-specific):
 *   RSSI_pred,i = K_i − PL(d_i; n) − min( Σ_c min(k_c · L_c,i , C_obs) , C_total ) − L_slab,i − b
 * where K_i collects TX power, antenna gains and feed losses (fixed), k_c is a scale factor per
 * wall material / zone type actually crossed by the survey rays, n the path-loss exponent in use
 * and b a global system-loss offset. Parameters are found by regularised least squares:
 *   J = mean_i (RSSI_meas,i − RSSI_pred,i)² + λ_k Σ_c (k_c − 1)² + λ_n (n − n₀)²
 * with bounded coordinate descent (golden-section line search per parameter, several sweeps).
 * Regularisation keeps parameters that the survey barely constrains close to their defaults.
 */
import type { DeviceProfile, Measurement, Project, SpreadingFactor, Vec2 } from './types';
import { buildScene, computeLink, endpointFromDevice, pathLossDb, type Endpoint, type Scene } from './propagation';
import { profileFor } from './analysis';
import { uid } from './defaults';

// ---------------------------------------------------------------------------------------------
// CSV import
// ---------------------------------------------------------------------------------------------

export interface ParsedSurvey {
  points: Measurement[];
  warnings: string[];
}

/**
 * Columns (header required, any order, case-insensitive):
 *   x, y            position — metres by default; use x_px / y_px for plan pixels, x_m / y_m explicit
 *   rssi | rssi_dbm required
 *   snr | snr_db    optional
 *   floor           optional (default 0)
 *   gateway         optional gateway name or id
 *   direction       optional ul|uplink|dl|downlink (default uplink)
 *   label           optional
 */
export function parseSurveyCsv(text: string, project: Project): ParsedSurvey {
  const ppm = project.pixelsPerMeter;
  if (!ppm) throw new Error('Calibrate the plan scale before importing measurements.');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (lines.length < 2) throw new Error('Survey CSV needs a header row and at least one reading.');
  const head = lines[0].split(/[,;\t]/).map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const ix = col('x', 'x_m', 'x_px');
  const iy = col('y', 'y_m', 'y_px');
  const ir = col('rssi', 'rssi_dbm', 'rssi(dbm)');
  if (ix < 0 || iy < 0) throw new Error('Survey CSV needs x and y columns (x/y in metres, or x_px/y_px).');
  if (ir < 0) throw new Error('Survey CSV needs an rssi (dBm) column.');
  const pixels = head[ix] === 'x_px';
  const isnr = col('snr', 'snr_db');
  const ifl = col('floor');
  const igw = col('gateway', 'gw', 'gateway_id');
  const idir = col('direction', 'dir', 'link');
  const ilab = col('label', 'name', 'id');
  const gws = project.devices.filter((d) => d.role === 'gateway');
  const warnings: string[] = [];
  const points: Measurement[] = [];
  const W = project.image?.width ?? Infinity;
  const H = project.image?.height ?? Infinity;
  lines.slice(1).forEach((line, n) => {
    const c = line.split(/[,;\t]/).map((v) => v.trim());
    const x = Number(c[ix]);
    const y = Number(c[iy]);
    const r = Number(c[ir]);
    const row = n + 2;
    if (![x, y, r].every(Number.isFinite)) {
      warnings.push(`Row ${row}: non-numeric x/y/rssi — skipped.`);
      return;
    }
    if (r > 30 || r < -160) {
      warnings.push(`Row ${row}: RSSI ${r} dBm out of range (−160…30) — skipped.`);
      return;
    }
    const pos: Vec2 = pixels ? { x, y } : { x: x * ppm, y: y * ppm };
    if (pos.x < 0 || pos.y < 0 || pos.x > W || pos.y > H) {
      warnings.push(`Row ${row}: position outside the plan — skipped.`);
      return;
    }
    let gatewayId: string | undefined;
    if (igw >= 0 && c[igw]) {
      const g = gws.find((d) => d.id === c[igw] || d.name.toLowerCase() === c[igw].toLowerCase());
      if (g) gatewayId = g.id;
      else warnings.push(`Row ${row}: gateway "${c[igw]}" not on the plan — best gateway assumed.`);
    }
    const dirRaw = idir >= 0 ? (c[idir] ?? '').toLowerCase() : '';
    const snr = isnr >= 0 ? Number(c[isnr]) : NaN;
    points.push({
      id: uid('m'),
      pos,
      floor: ifl >= 0 && c[ifl] !== '' ? Math.round(Number(c[ifl])) || 0 : 0,
      rssiDbm: r,
      snrDb: Number.isFinite(snr) ? snr : undefined,
      gatewayId,
      direction: dirRaw.startsWith('d') ? 'downlink' : 'uplink',
      label: ilab >= 0 ? c[ilab] : undefined,
    });
  });
  if (!points.length) throw new Error(`No valid readings. ${warnings.slice(0, 3).join(' ')}`);
  return { points, warnings };
}

export function surveyToCsv(points: Measurement[], project: Project): string {
  const ppm = project.pixelsPerMeter ?? 1;
  const name = (id?: string) => project.devices.find((d) => d.id === id)?.name ?? '';
  return [
    'x,y,floor,rssi,snr,gateway,direction,label',
    ...points.map((m) => [(m.pos.x / ppm).toFixed(2), (m.pos.y / ppm).toFixed(2), m.floor, m.rssiDbm.toFixed(1), m.snrDb?.toFixed(1) ?? '', name(m.gatewayId), m.direction, m.label ?? ''].join(',')),
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Prediction
// ---------------------------------------------------------------------------------------------

interface Ctx {
  scene: Scene;
  gws: Array<{ id: string; ep: Endpoint }>;
  probe: Endpoint;
  sf: SpreadingFactor;
}

function context(project: Project, profiles: DeviceProfile[]): Ctx {
  const scene = buildScene(project);
  const gws = project.devices
    .filter((d) => d.role === 'gateway')
    .flatMap((g) => {
      const p = profileFor(profiles, g.profileId);
      return p ? [{ id: g.id, ep: endpointFromDevice(g, p, scene.ppm) }] : [];
    });
  const ref = profileFor(profiles, project.referenceNodeProfileId) ?? profiles.find((p) => p.role === 'node');
  if (!ref) throw new Error('No node profile available for the survey probe.');
  const probe = endpointFromDevice(
    { id: 'probe', name: 'probe', role: 'node', pos: { x: 0, y: 0 }, heightM: project.referenceNodeHeightM, floor: 0, headingDeg: 0, downtiltDeg: 0, profileId: ref.id },
    ref,
    scene.ppm,
  );
  return { scene, gws, probe, sf: project.phy.planningSf };
}

function linkFor(ctx: Ctx, project: Project, m: Measurement) {
  const probe: Endpoint = { ...ctx.probe, pos: { x: m.pos.x / ctx.scene.ppm, y: m.pos.y / ctx.scene.ppm }, floor: m.floor };
  const cands = m.gatewayId ? ctx.gws.filter((g) => g.id === m.gatewayId) : ctx.gws;
  let best: { id: string; link: ReturnType<typeof computeLink>; ep: Endpoint } | null = null;
  for (const g of cands) {
    const link = computeLink(ctx.scene, g.ep, probe, project.phy, ctx.sf, true);
    const v = m.direction === 'uplink' ? link.uplink.rssiDbm : link.downlink.rssiDbm;
    const bv = best ? (m.direction === 'uplink' ? best.link.uplink.rssiDbm : best.link.downlink.rssiDbm) : -Infinity;
    if (v > bv) best = { id: g.id, link, ep: g.ep };
  }
  return best ? { ...best, probe } : null;
}

export interface Residual {
  id: string;
  label?: string;
  measured: number;
  predicted: number;
  /** measured − predicted, dB */
  error: number;
  gatewayId: string;
}

export interface ErrorStats {
  n: number;
  meanDb: number;
  rmseDb: number;
  stdDb: number;
  maxAbsDb: number;
}

export function stats(res: Residual[]): ErrorStats {
  const n = res.length;
  if (!n) return { n: 0, meanDb: NaN, rmseDb: NaN, stdDb: NaN, maxAbsDb: NaN };
  const mean = res.reduce((a, r) => a + r.error, 0) / n;
  const rmse = Math.sqrt(res.reduce((a, r) => a + r.error * r.error, 0) / n);
  const std = Math.sqrt(res.reduce((a, r) => a + (r.error - mean) ** 2, 0) / n);
  return { n, meanDb: mean, rmseDb: rmse, stdDb: std, maxAbsDb: Math.max(...res.map((r) => Math.abs(r.error))) };
}

export function residuals(project: Project, profiles: DeviceProfile[], points: Measurement[]): Residual[] {
  const ctx = context(project, profiles);
  if (!ctx.gws.length) throw new Error('Place at least one gateway before comparing measurements.');
  return points.flatMap((m) => {
    const l = linkFor(ctx, project, m);
    if (!l) return [];
    const predicted = m.direction === 'uplink' ? l.link.uplink.rssiDbm : l.link.downlink.rssiDbm;
    return [{ id: m.id, label: m.label, measured: m.rssiDbm, predicted, error: m.rssiDbm - predicted, gatewayId: l.id }];
  });
}

// ---------------------------------------------------------------------------------------------
// Fitting
// ---------------------------------------------------------------------------------------------

export interface FitParams {
  exponent: number;
  offsetDb: number;
  materialScale: Record<string, number>;
  zoneScale: Record<string, number>;
}

export interface FitResult {
  params: FitParams;
  before: ErrorStats;
  after: ErrorStats;
  residualsBefore: Residual[];
  residualsAfter: Residual[];
  /** Number of readings whose ray crosses each fitted class (how well it is constrained). */
  support: Record<string, number>;
  notes: string[];
}

interface Pre {
  m: Measurement;
  gatewayId: string;
  K: number; // everything except path loss, obstacles, slabs, offset
  d3: number;
  hTx: number;
  hRx: number;
  slab: number;
  crossings: Array<{ cls: string; raw: number }>; // cls = 'm:<materialId>' | 'z:<zoneTypeId>'
}

export function fitCalibration(
  project: Project,
  profiles: DeviceProfile[],
  points: Measurement[],
  opts: { lambdaScale?: number; lambdaExponent?: number; fitOffset?: boolean; sweeps?: number } = {},
): FitResult {
  if (points.length < 3) throw new Error('Need at least 3 readings to calibrate.');
  const ctx = context(project, profiles);
  if (!ctx.gws.length) throw new Error('Place at least one gateway before calibrating.');
  const prop = project.propagation;
  const scene = ctx.scene;
  const capObs = prop.perObstacleCapDb;
  const capTot = prop.totalObstacleCapDb;
  const n0 = scene.n;
  const off0 = prop.calibrationOffsetDb ?? 0;
  const pre: Pre[] = [];
  for (const m of points) {
    const l = linkFor(ctx, project, m);
    if (!l) continue;
    const L = l.link;
    const dir = m.direction === 'uplink' ? L.uplink : L.downlink;
    const totalLoss = L.pathLossDb + L.obstacles.totalDb + L.slabLossDb + off0;
    const K = dir.rssiDbm + totalLoss;
    const zGw = l.ep.floor * prop.floorHeightM + l.ep.heightM;
    const zN = l.probe.floor * prop.floorHeightM + l.probe.heightM;
    pre.push({
      m,
      gatewayId: l.id,
      K,
      d3: L.distance3dM,
      hTx: Math.max(zGw, 0.5),
      hRx: Math.max(zN, 0.5),
      slab: L.slabLossDb,
      crossings: [
        ...L.obstacles.walls.map((w) => ({ cls: `m:${w.materialId}`, raw: w.baseLossDb * w.multiplier * w.weight })),
        ...L.obstacles.zones.map((z) => ({ cls: `z:${z.typeId}`, raw: z.rawDb })),
      ],
    });
  }
  const support: Record<string, number> = {};
  for (const p of pre) for (const c of new Set(p.crossings.map((x) => x.cls))) support[c] = (support[c] ?? 0) + 1;
  const classes = Object.keys(support);

  type Vec = { n: number; b: number; k: Record<string, number> };
  const predict = (p: Pre, v: Vec): number => {
    let obs = 0;
    for (const c of p.crossings) obs += Math.min((v.k[c.cls] ?? 1) * c.raw, capObs);
    obs = Math.min(obs, capTot);
    return p.K - pathLossDb(p.d3, scene.freqMHz, v.n, prop.model, p.hTx, p.hRx) - obs - p.slab - v.b;
  };
  const lk = opts.lambdaScale ?? 4;
  const ln = opts.lambdaExponent ?? 20;
  const J = (v: Vec): number => {
    let s = 0;
    for (const p of pre) s += (p.m.rssiDbm - predict(p, v)) ** 2;
    s /= Math.max(1, pre.length);
    for (const c of classes) s += lk * ((v.k[c] ?? 1) - 1) ** 2;
    s += ln * (v.n - n0) ** 2;
    return s;
  };
  const golden = (f: (x: number) => number, lo: number, hi: number): number => {
    const g = (Math.sqrt(5) - 1) / 2;
    let a = lo;
    let b = hi;
    let c = b - g * (b - a);
    let d = a + g * (b - a);
    let fc = f(c);
    let fd = f(d);
    for (let i = 0; i < 40; i++) {
      if (fc < fd) {
        b = d;
        d = c;
        fd = fc;
        c = b - g * (b - a);
        fc = f(c);
      } else {
        a = c;
        c = d;
        fc = fd;
        d = a + g * (b - a);
        fd = f(d);
      }
    }
    return (a + b) / 2;
  };
  const v: Vec = { n: n0, b: off0, k: Object.fromEntries(classes.map((c) => [c, 1])) };
  const sweeps = opts.sweeps ?? 6;
  const fitOffset = opts.fitOffset ?? true;
  for (let s = 0; s < sweeps; s++) {
    v.n = golden((x) => J({ ...v, n: x }), 1.5, 5);
    if (fitOffset) v.b = golden((x) => J({ ...v, b: x }), -25, 25);
    for (const c of classes) v.k[c] = golden((x) => J({ ...v, k: { ...v.k, [c]: x } }), 0.1, 3.5);
  }
  const mk = (val: Vec): Residual[] =>
    pre.map((p) => {
      const predicted = predict(p, val);
      return { id: p.m.id, label: p.m.label, measured: p.m.rssiDbm, predicted, error: p.m.rssiDbm - predicted, gatewayId: p.gatewayId };
    });
  const before = mk({ n: n0, b: off0, k: {} });
  const after = mk(v);
  const notes: string[] = [];
  for (const c of classes) if (support[c] < 3) notes.push(`${c.startsWith('m:') ? 'Material' : 'Zone type'} "${c.slice(2)}" crossed by only ${support[c]} reading(s) — weakly constrained, kept near default.`);
  if (pre.length < points.length) notes.push(`${points.length - pre.length} reading(s) had no reachable gateway and were ignored.`);
  return {
    params: {
      exponent: v.n,
      offsetDb: v.b,
      materialScale: Object.fromEntries(classes.filter((c) => c.startsWith('m:')).map((c) => [c.slice(2), v.k[c]])),
      zoneScale: Object.fromEntries(classes.filter((c) => c.startsWith('z:')).map((c) => [c.slice(2), v.k[c]])),
    },
    before: stats(before),
    after: stats(after),
    residualsBefore: before,
    residualsAfter: after,
    support,
    notes,
  };
}

/** Write fitted parameters back into a project. */
export function applyFit(project: Project, params: FitParams): Project {
  const explicit = project.walls.some((w) => !w.draft) || project.zones.length > 0;
  return {
    ...project,
    propagation: {
      ...project.propagation,
      ...(explicit ? { exponentClean: +params.exponent.toFixed(2) } : { exponentBulk: +params.exponent.toFixed(2) }),
      calibrationOffsetDb: +params.offsetDb.toFixed(2),
    },
    materials: project.materials.map((m) => (params.materialScale[m.id] !== undefined ? { ...m, lossDb: +(m.lossDb * params.materialScale[m.id]).toFixed(2) } : m)),
    walls: project.walls.map((w) => (w.lossOverrideDb !== undefined && params.materialScale[w.materialId] !== undefined ? { ...w, lossOverrideDb: +(w.lossOverrideDb * params.materialScale[w.materialId]).toFixed(2) } : w)),
    zoneTypes: project.zoneTypes.map((z) => (params.zoneScale[z.id] !== undefined ? { ...z, value: +(z.value * params.zoneScale[z.id]).toFixed(3) } : z)),
    zones: project.zones.map((z) => (z.valueOverride !== undefined && params.zoneScale[z.typeId] !== undefined ? { ...z, valueOverride: +(z.valueOverride * params.zoneScale[z.typeId]).toFixed(3) } : z)),
  };
}

// ---------------------------------------------------------------------------------------------
// Synthetic survey (demo + tests): readings from a "true" building that differs from the model.
// ---------------------------------------------------------------------------------------------

export function syntheticSurvey(
  project: Project,
  profiles: DeviceProfile[],
  truth: Partial<FitParams>,
  count = 40,
  noiseDb = 2,
  seed = 7,
): Measurement[] {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const truthProject = applyFit(project, {
    exponent: truth.exponent ?? buildScene(project).n,
    offsetDb: truth.offsetDb ?? 0,
    materialScale: truth.materialScale ?? {},
    zoneScale: truth.zoneScale ?? {},
  });
  if (!project.image || !project.pixelsPerMeter) throw new Error('Plan and scale required.');
  const pts: Measurement[] = [];
  for (let i = 0; i < count * 4 && pts.length < count; i++) {
    const pos = { x: rnd() * project.image.width, y: rnd() * project.image.height };
    pts.push({ id: uid('m'), pos, floor: 0, rssiDbm: 0, direction: 'uplink', label: `S${pts.length + 1}` });
  }
  const res = residuals(truthProject, profiles, pts);
  const byId = new Map(res.map((r) => [r.id, r]));
  return pts
    .filter((p) => byId.has(p.id))
    .map((p) => {
      const r = byId.get(p.id)!;
      return { ...p, rssiDbm: +(r.predicted + gauss() * noiseDb).toFixed(1), gatewayId: r.gatewayId };
    })
    .filter((p) => p.rssiDbm > -140);
}
