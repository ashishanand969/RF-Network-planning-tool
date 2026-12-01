/**
 * Gateway placement optimizer with redundancy targets — removes guesswork from
 * "how far apart / how many gateways".
 *
 * Problem: choose K gateway positions from a candidate grid so that every node is heard by
 * at least R gateways with margin ≥ fade target (R = redundancy), while also maximising
 * covered floor area.
 *
 * Method (greedy weighted set-cover + local refinement):
 *  1. Candidates: grid every `candidateSpacingM` metres inside the plan (optionally only
 *     inside the building envelope, and never inside cold rooms).
 *  2. Precompute margin[c][node] for every candidate c (full ray-wall physics, both directions)
 *     and margin[c][sample] on a coarse area grid.
 *  3. Greedy: repeatedly add the candidate with the largest gain of
 *       Σ_nodes  w · [cnt_n < R ∧ margin ≥ fade]  +  λ · Σ_samples [newly covered]
 *     — i.e. it serves under-redundant nodes first, then area.
 *  4. Local search: try moving each chosen gateway to neighbouring candidates and keep improvements.
 *  5. `minGateways` mode: increase K until every node reaches R (or maxK hit).
 *
 * Also reports maximum allowable path loss (MAPL) and the clear-path range of a link so the
 * user can see the theoretical gateway-to-node distance budget.
 */
import type { Device, DeviceProfile, Project, SpreadingFactor, Vec2 } from './types';
import { buildScene, computeLink, endpointFromDevice, logDistanceDb, type Endpoint, type Scene } from './propagation';
import { sensitivityDbm } from './lora';
import { profileFor } from './analysis';
import { pointInPolygon } from './geometry';

export interface OptimizerOptions {
  gatewayProfileId: string;
  gatewayHeightM: number;
  /** Number of gateways that must hear each node (1 = coverage only, 2+ = redundancy). */
  redundancy: number;
  /** Fixed number of gateways, or null = find the minimum needed. */
  gatewayCount: number | null;
  maxGateways: number;
  candidateSpacingM: number;
  /** Keep existing gateways and only add new ones. */
  keepExisting: boolean;
  /** Weight of area coverage relative to node redundancy (0–1). */
  areaWeight: number;
  /**
   * Minimum spacing between gateways, metres. Redundancy only helps if gateways fail
   * independently (power, blockage by a forklift/rack, local interference) — co-located
   * gateways are a single point of failure. Default: max(10 m, 20 % of plan diagonal).
   */
  minSeparationM?: number;
  /** Floor the new gateways go on (default 0). */
  gatewayFloor?: number;
}

export interface OptimizerResult {
  positions: Vec2[]; // plan pixels, new gateways only
  perNodeCount: Array<{ nodeId: string; name: string; count: number; bestMarginDb: number }>;
  nodesMeetingRedundancy: number;
  totalNodes: number;
  areaCoverage: number;
  candidatesEvaluated: number;
  iterations: number;
  ms: number;
  /** Warnings (unmet targets, widened spacing). */
  notes: string[];
  /** Informational remarks. */
  info: string[];
}

/** Maximum allowable path loss for the weaker direction, dB (excluding fade margin). */
export function maxAllowablePathLoss(gw: Endpoint, node: Endpoint, sf: SpreadingFactor, bwKHz: 125 | 250 | 500, fadeDb: number): { ulDb: number; dlDb: number; limiting: 'uplink' | 'downlink' } {
  const ul = node.txPowerDbm - node.feedLossDb - node.bodyLossDb - gw.feedLossDb - sensitivityDbm(sf, bwKHz, gw.noiseFigureDb) - fadeDb;
  const dl = gw.txPowerDbm - gw.feedLossDb - node.feedLossDb - node.bodyLossDb - sensitivityDbm(sf, bwKHz, node.noiseFigureDb) - fadeDb;
  return { ulDb: ul, dlDb: dl, limiting: ul <= dl ? 'uplink' : 'downlink' };
}

/** Clear-path range (metres) at which log-distance loss + extraLoss equals the MAPL + antenna gains. */
export function rangeForBudget(budgetDb: number, freqMHz: number, n: number, extraLossDb = 0): number {
  let lo = 1;
  let hi = 10_000_000;
  if (logDistanceDb(lo, freqMHz, n) + extraLossDb > budgetDb) return 0;
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(lo * hi);
    if (logDistanceDb(mid, freqMHz, n) + extraLossDb > budgetDb) hi = mid;
    else lo = mid;
  }
  return lo;
}

function envelopeContains(project: Project, p: Vec2): boolean {
  // Avoid candidates inside flat-loss zones (cold rooms, buildings).
  for (const z of project.zones) {
    const t = project.zoneTypes.find((zt) => zt.id === z.typeId);
    if (t?.mode === 'flat' && z.polygon.length >= 3 && pointInPolygon(p, z.polygon)) return false;
  }
  return true;
}

export function optimizeGateways(project: Project, profiles: DeviceProfile[], opts: OptimizerOptions): OptimizerResult {
  const t0 = performance.now();
  const notes: string[] = [];
  if (!project.image || !project.pixelsPerMeter) throw new Error('Calibrate the plan scale before optimizing.');
  const gwProf = profileFor(profiles, opts.gatewayProfileId);
  if (!gwProf) throw new Error('Choose a gateway profile.');
  if (opts.redundancy < 1 || !Number.isInteger(opts.redundancy)) throw new Error('Redundancy must be an integer ≥ 1.');
  const scene: Scene = buildScene(project);
  const ppm = scene.ppm;
  const fade = project.phy.fadeMarginDb;
  const widthM = project.image.width / ppm;
  const heightM = project.image.height / ppm;
  const spacing = Math.max(opts.candidateSpacingM, Math.sqrt((widthM * heightM) / 900)); // ≤ ~900 candidates

  // Candidates (metres)
  const cands: Vec2[] = [];
  for (let y = spacing / 2; y < heightM; y += spacing) {
    for (let x = spacing / 2; x < widthM; x += spacing) {
      if (envelopeContains(project, { x: x * ppm, y: y * ppm })) cands.push({ x, y });
    }
  }
  if (spacing > opts.candidateSpacingM + 1e-6) notes.push(`Candidate spacing widened to ${spacing.toFixed(1)} m to bound runtime.`);

  // Nodes (or a uniform sample if none are placed)
  const nodeDevs = project.devices.filter((d) => d.role === 'node');
  const refProf = profileFor(profiles, project.referenceNodeProfileId) ?? profiles.find((p) => p.role === 'node')!;
  const nodeEps: Array<{ dev: Device | null; ep: Endpoint; sf: SpreadingFactor; name: string; id: string }> = nodeDevs.flatMap((n) => {
    const p = profileFor(profiles, n.profileId);
    return p ? [{ dev: n, ep: endpointFromDevice(n, p, ppm), sf: (n.sf ?? project.phy.planningSf) as SpreadingFactor, name: n.name, id: n.id }] : [];
  });
  if (!nodeEps.length) notes.push('No nodes placed — optimizing for area coverage only.');

  // Area samples (coarse ~3 m) using the reference node
  const areaStep = Math.max(3, Math.sqrt((widthM * heightM) / 400));
  const samples: Endpoint[] = [];
  const refDev: Device = { id: 'ref', name: 'ref', role: 'node', pos: { x: 0, y: 0 }, heightM: project.referenceNodeHeightM, floor: opts.gatewayFloor ?? 0, headingDeg: 0, downtiltDeg: 0, profileId: refProf.id };
  const refEp = endpointFromDevice(refDev, refProf, ppm);
  for (let y = areaStep / 2; y < heightM; y += areaStep) for (let x = areaStep / 2; x < widthM; x += areaStep) samples.push({ ...refEp, pos: { x, y } });

  const gwDev = (pos: Vec2): Endpoint => ({
    ...endpointFromDevice(
      { id: 'cand', name: 'cand', role: 'gateway', pos: { x: pos.x * ppm, y: pos.y * ppm }, heightM: opts.gatewayHeightM, floor: opts.gatewayFloor ?? 0, headingDeg: 0, downtiltDeg: 0, profileId: gwProf.id },
      gwProf,
      ppm,
    ),
  });
  const okMatrix = (eps: Endpoint[], sfs: SpreadingFactor[]): Array<{ ok: Uint8Array; margin: Float32Array }> =>
    cands.map((c) => {
      const g = gwDev(c);
      const ok = new Uint8Array(eps.length);
      const margin = new Float32Array(eps.length);
      eps.forEach((e, i) => {
        const l = computeLink(scene, g, e, project.phy, sfs[i], false);
        margin[i] = Math.min(l.uplink.marginDb, l.downlink.marginDb);
        ok[i] = margin[i] >= fade ? 1 : 0;
      });
      return { ok, margin };
    });

  const nodeM = okMatrix(nodeEps.map((n) => n.ep), nodeEps.map((n) => n.sf));
  const areaM = okMatrix(samples, samples.map(() => project.phy.planningSf));

  // Existing gateways count toward redundancy when kept
  const baseCount = new Int32Array(nodeEps.length);
  const baseArea = new Uint8Array(samples.length);
  const existing = project.devices.filter((d) => d.role === 'gateway');
  if (opts.keepExisting) {
    for (const g of existing) {
      const p = profileFor(profiles, g.profileId);
      if (!p) continue;
      const ep = endpointFromDevice(g, p, ppm);
      nodeEps.forEach((n, i) => {
        const l = computeLink(scene, ep, n.ep, project.phy, n.sf, false);
        if (Math.min(l.uplink.marginDb, l.downlink.marginDb) >= fade) baseCount[i]++;
      });
      samples.forEach((s, i) => {
        const l = computeLink(scene, ep, s, project.phy, project.phy.planningSf, false);
        if (Math.min(l.uplink.marginDb, l.downlink.marginDb) >= fade) baseArea[i] = 1;
      });
    }
  }

  const minSep = opts.minSeparationM ?? Math.max(10, 0.2 * Math.hypot(widthM, heightM));
  const existingM = opts.keepExisting ? existing.map((g) => ({ x: g.pos.x / ppm, y: g.pos.y / ppm })) : [];
  const farEnough = (c: number, others: number[]): boolean => {
    const p = cands[c];
    for (const k of others) if (Math.hypot(cands[k].x - p.x, cands[k].y - p.y) < minSep) return false;
    for (const e of existingM) if (Math.hypot(e.x - p.x, e.y - p.y) < minSep) return false;
    return true;
  };
  const R = opts.redundancy;
  const nodeW = 10;
  const areaW = (opts.areaWeight * nodeW * Math.max(1, nodeEps.length)) / Math.max(1, samples.length);

  const score = (chosen: number[]): number => {
    let s = 0;
    for (let i = 0; i < nodeEps.length; i++) {
      let c = baseCount[i];
      for (const k of chosen) c += nodeM[k].ok[i];
      s += nodeW * Math.min(c, R);
    }
    for (let j = 0; j < samples.length; j++) {
      let cov = baseArea[j];
      for (const k of chosen) if (!cov && areaM[k].ok[j]) cov = 1;
      s += areaW * cov;
    }
    // tiny tie-breaker: prefer larger summed margins (robustness)
    for (const k of chosen) for (let i = 0; i < nodeEps.length; i++) s += 1e-4 * Math.max(-50, Math.min(30, nodeM[k].margin[i]));
    return s;
  };
  const allMet = (chosen: number[]): boolean =>
    nodeEps.every((_, i) => baseCount[i] + chosen.reduce((a, k) => a + nodeM[k].ok[i], 0) >= R);

  const greedy = (k: number): number[] => {
    const chosen: number[] = [];
    for (let step = 0; step < k; step++) {
      let best = -1;
      let bestS = -Infinity;
      for (let c = 0; c < cands.length; c++) {
        if (chosen.includes(c) || !farEnough(c, chosen)) continue;
        const s = score([...chosen, c]);
        if (s > bestS) {
          bestS = s;
          best = c;
        }
      }
      if (best < 0) break;
      chosen.push(best);
    }
    return chosen;
  };

  let iterations = 0;
  const refine = (chosen: number[]): number[] => {
    let cur = [...chosen];
    let curS = score(cur);
    let improved = true;
    while (improved && iterations < 40) {
      improved = false;
      iterations++;
      for (let i = 0; i < cur.length; i++) {
        const p = cands[cur[i]];
        for (let c = 0; c < cands.length; c++) {
          if (cur.includes(c) || !farEnough(c, cur.filter((_, j) => j !== i))) continue;
          const q = cands[c];
          if (Math.abs(q.x - p.x) > spacing * 3.5 || Math.abs(q.y - p.y) > spacing * 3.5) continue;
          const trial = [...cur];
          trial[i] = c;
          const s = score(trial);
          if (s > curS + 1e-6) {
            cur = trial;
            curS = s;
            improved = true;
          }
        }
      }
    }
    return cur;
  };

  let chosen: number[];
  if (opts.gatewayCount !== null) {
    chosen = refine(greedy(Math.max(1, opts.gatewayCount)));
  } else {
    chosen = [];
    for (let k = 1; k <= opts.maxGateways; k++) {
      chosen = refine(greedy(k));
      if (allMet(chosen) && (nodeEps.length > 0 || k >= 1)) break;
    }
    if (!allMet(chosen)) notes.push(`Redundancy ${R} not reachable for every node with ≤ ${opts.maxGateways} gateways at this height/profile.`);
  }

  const perNodeCount = nodeEps.map((n, i) => ({
    nodeId: n.id,
    name: n.name,
    count: baseCount[i] + chosen.reduce((a, k) => a + nodeM[k].ok[i], 0),
    bestMarginDb: chosen.reduce((a, k) => Math.max(a, nodeM[k].margin[i]), -Infinity),
  }));
  let covered = 0;
  for (let j = 0; j < samples.length; j++) if (baseArea[j] || chosen.some((k) => areaM[k].ok[j])) covered++;

  const info = [`Gateways kept ≥ ${minSep.toFixed(0)} m apart so redundant links fail independently.`];
  return {
    positions: chosen.map((k) => ({ x: Math.round(cands[k].x * ppm), y: Math.round(cands[k].y * ppm) })),
    perNodeCount,
    nodesMeetingRedundancy: perNodeCount.filter((p) => p.count >= R).length,
    totalNodes: perNodeCount.length,
    areaCoverage: samples.length ? covered / samples.length : 0,
    candidatesEvaluated: cands.length,
    iterations,
    ms: performance.now() - t0,
    notes,
    info,
  };
}

/** Per-node count of gateways meeting the fade margin (redundancy level). */
export function redundancyCounts(project: Project, profiles: DeviceProfile[]): Map<string, number> {
  const scene = buildScene(project);
  const fade = project.phy.fadeMarginDb;
  const gws = project.devices
    .filter((d) => d.role === 'gateway')
    .flatMap((g) => {
      const p = profileFor(profiles, g.profileId);
      return p ? [endpointFromDevice(g, p, scene.ppm)] : [];
    });
  const out = new Map<string, number>();
  for (const n of project.devices.filter((d) => d.role === 'node')) {
    const p = profileFor(profiles, n.profileId);
    if (!p) continue;
    const ep = endpointFromDevice(n, p, scene.ppm);
    const sf = (n.sf ?? project.phy.planningSf) as SpreadingFactor;
    let c = 0;
    for (const g of gws) {
      const l = computeLink(scene, g, ep, project.phy, sf, false);
      if (Math.min(l.uplink.marginDb, l.downlink.marginDb) >= fade) c++;
    }
    out.set(n.id, c);
  }
  return out;
}

export interface EffectiveRange {
  /** Per-direction max reach (m) where min(UL,DL) margin ≥ fade, at 5° steps. min/median/max are over range-limited rays only (NaN if every ray reaches the plan edge). */
  rays: Array<{ bearingDeg: number; reachM: number; hitEdge: boolean }>;
  minM: number;
  medianM: number;
  maxM: number;
  /** Fraction of rays that reached the plan edge still above target. */
  edgeFraction: number;
}

/**
 * Real-geometry range: march along 72 rays from a gateway position through the actual walls
 * and zones until the fade-margin target is lost (or the plan edge is reached).
 * Unlike a free-space MAPL range, this is the distance that matters on *this* floor plan.
 */
export function effectiveRange(scene: Scene, gw: Endpoint, ref: Endpoint, project: Project, stepM = 1): EffectiveRange {
  if (!project.image) throw new Error('No plan');
  const W = project.image.width / scene.ppm;
  const H = project.image.height / scene.ppm;
  const node: Endpoint = { ...ref, pos: { x: 0, y: 0 }, floor: gw.floor };
  const rays: EffectiveRange['rays'] = [];
  for (let b = 0; b < 360; b += 5) {
    const r = (b * Math.PI) / 180;
    const dx = Math.sin(r);
    const dy = -Math.cos(r);
    let reach = 0;
    let hitEdge = true;
    for (let d = stepM; ; d += stepM) {
      const x = gw.pos.x + dx * d;
      const y = gw.pos.y + dy * d;
      if (x < 0 || y < 0 || x > W || y > H) break;
      node.pos.x = x;
      node.pos.y = y;
      const l = computeLink(scene, gw, node, project.phy, project.phy.planningSf, false);
      if (Math.min(l.uplink.marginDb, l.downlink.marginDb) < project.phy.fadeMarginDb) {
        hitEdge = false;
        break;
      }
      reach = d;
    }
    rays.push({ bearingDeg: b, reachM: reach, hitEdge });
  }
  // Only rays that actually lost the target are range-limited; rays that hit the plan edge are not.
  const limited = rays.filter((r) => !r.hitEdge).map((r) => r.reachM).sort((a, b) => a - b);
  return {
    rays,
    minM: limited.length ? limited[0] : NaN,
    medianM: limited.length ? limited[Math.floor(limited.length / 2)] : NaN,
    maxM: limited.length ? limited[limited.length - 1] : NaN,
    edgeFraction: rays.filter((r) => r.hitEdge).length / rays.length,
  };
}
