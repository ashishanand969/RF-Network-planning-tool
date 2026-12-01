/** Project-level evaluation: per-node links, compliance, ranked diagnostics with remediations. */
import type { Device, DeviceProfile, Project, SpreadingFactor, Vec2 } from './types';
import { bestLink, buildScene, computeLink, endpointFromDevice, type Endpoint, type LinkResult, type Scene } from './propagation';
import { checkCompliance, REGIONS, type ComplianceResult } from './regulatory';
import { SNR_FLOOR_DB, timeOnAir } from './lora';
import { isDirectional, fileLossDb } from './antenna';
import { bearingDeg, dist, lerp, pointInPolygon, wrap180, wrap360 } from './geometry';

export interface Suggestion {
  kind: 'sf' | 'rotateGateway' | 'rotateNode' | 'txPower' | 'relocate' | 'obstacle' | 'addGateway' | 'info';
  text: string;
  gainDb?: number;
  /** Optional one-click patch to apply to a device. */
  apply?: { deviceId: string; patch: Partial<Device> };
}

export interface NodeResult {
  node: Device;
  gatewayId: string | null;
  gatewayName: string;
  link: LinkResult | null;
  sf: SpreadingFactor;
  /** Number of gateways meeting the fade margin (redundancy level). */
  redundancy: number;
  /** Uplink margin minus fade-margin target (≥ 0 = meets target). */
  slackDb: number;
  status: 'ok' | 'low' | 'unreachable';
  suggestions: Suggestion[];
}

export interface DeviceCompliance {
  device: Device;
  result: ComplianceResult;
}

export interface Evaluation {
  scene: Scene;
  nodes: NodeResult[];
  compliance: DeviceCompliance[];
  gatewayEps: Array<{ device: Device; ep: Endpoint }>;
  errors: string[];
}

export function profileFor(profiles: DeviceProfile[], id: string): DeviceProfile | undefined {
  return profiles.find((p) => p.id === id);
}

function zoneNameAt(project: Project, pos: Vec2): string | null {
  for (const z of project.zones) if (z.polygon.length >= 3 && pointInPolygon(pos, z.polygon)) return z.name;
  return null;
}

export function evaluateProject(project: Project, profiles: DeviceProfile[]): Evaluation {
  const errors: string[] = [];
  const scene = buildScene(project);
  const ppm = scene.ppm;
  const gws = project.devices.filter((d) => d.role === 'gateway');
  const gatewayEps: Array<{ device: Device; ep: Endpoint }> = [];
  for (const g of gws) {
    const prof = profileFor(profiles, g.profileId);
    if (!prof) {
      errors.push(`${g.name}: profile "${g.profileId}" not found.`);
      continue;
    }
    gatewayEps.push({ device: g, ep: endpointFromDevice(g, prof, ppm) });
  }
  const nodeDevs = project.devices.filter((d) => d.role === 'node');
  const fade = project.phy.fadeMarginDb;
  const results: NodeResult[] = [];
  for (const n of nodeDevs) {
    const prof = profileFor(profiles, n.profileId);
    const sf = n.sf ?? project.phy.planningSf;
    if (!prof) {
      errors.push(`${n.name}: profile "${n.profileId}" not found.`);
      continue;
    }
    const ep = endpointFromDevice(n, prof, ppm);
    const best = bestLink(scene, gatewayEps, ep, project.phy, sf);
    if (!best) {
      results.push({ node: n, gatewayId: null, gatewayName: '—', link: null, sf, redundancy: 0, slackDb: -Infinity, status: 'unreachable', suggestions: [{ kind: 'addGateway', text: 'Place at least one gateway.' }] });
      continue;
    }
    const worst = Math.min(best.link.uplink.marginDb, best.link.downlink.marginDb);
    let redundancy = 0;
    for (const g of gatewayEps) {
      const l = g.device.id === best.gatewayId ? best.link : computeLink(scene, g.ep, ep, project.phy, sf, false);
      if (Math.min(l.uplink.marginDb, l.downlink.marginDb) >= fade) redundancy++;
    }
    const slack = worst - fade;
    results.push({
      node: n,
      gatewayId: best.gatewayId,
      gatewayName: gws.find((g) => g.id === best.gatewayId)?.name ?? best.gatewayId,
      link: best.link,
      sf,
      redundancy,
      slackDb: slack,
      status: worst < 0 ? 'unreachable' : slack < 0 ? 'low' : 'ok',
      suggestions: [],
    });
  }

  const compliance: DeviceCompliance[] = [];
  for (const d of project.devices) {
    const prof = profileFor(profiles, d.profileId);
    if (!prof) continue;
    const sf = d.role === 'node' ? (d.sf ?? project.phy.planningSf) : project.phy.planningSf;
    const toa = timeOnAir({ sf, bwKHz: project.phy.bandwidthKHz, codingRate: project.phy.codingRate, payloadBytes: project.phy.payloadBytes, preambleSymbols: project.phy.preambleSymbols, explicitHeader: project.phy.explicitHeader, crc: project.phy.crc }).totalMs;
    const served = results.filter((r) => r.gatewayId === d.id).length;
    compliance.push({
      device: d,
      result: checkCompliance(project.regulatory.region, project.regulatory.categoryId, {
        txPowerDbm: d.txPowerDbm ?? prof.txPowerDbm,
        antennaPeakGainDbi: prof.pattern.peakGainDbi,
        cableLossDb: prof.cableLossDb + fileLossDb(prof.file),
        role: d.role,
        toaMs: toa,
        // Gateway duty-cycle assumption: one downlink (ACK/MAC) per served node per hour.
        packetsPerHour: d.role === 'node' ? project.phy.uplinksPerHour : Math.max(served, 1),
      }),
    });
  }

  const ev: Evaluation = { scene, nodes: results, compliance, gatewayEps, errors };
  for (const r of results) r.suggestions = suggestFor(project, profiles, ev, r);
  results.sort((a, b) => a.slackDb - b.slackDb);
  return ev;
}

function marginFor(scene: Scene, gwEp: Endpoint, nodeEp: Endpoint, project: Project, sf: SpreadingFactor): number {
  const l = computeLink(scene, gwEp, nodeEp, project.phy, sf, false);
  return Math.min(l.uplink.marginDb, l.downlink.marginDb);
}

function suggestFor(project: Project, profiles: DeviceProfile[], ev: Evaluation, r: NodeResult): Suggestion[] {
  const out: Suggestion[] = [];
  const link = r.link;
  if (!link) return out;
  const fade = project.phy.fadeMarginDb;
  const { scene } = ev;
  const region = REGIONS[project.regulatory.region];
  const n = r.node;
  const nodeProf = profileFor(profiles, n.profileId)!;
  const nodeEp = endpointFromDevice(n, nodeProf, scene.ppm);
  const gwEntry = ev.gatewayEps.find((g) => g.device.id === r.gatewayId)!;
  const gwDev = gwEntry.device;
  const target = zoneNameAt(project, n.pos) ?? n.name;
  const sfMaxAllowed = Math.min(project.phy.sfMax, project.phy.bandwidthKHz === 125 ? region.maxUplinkSf125 : 12) as SpreadingFactor;

  if (r.status === 'ok' && r.redundancy < project.redundancyTarget) {
    out.push({
      kind: 'addGateway',
      text: `${n.name} is heard by ${r.redundancy} gateway(s) — below the redundancy target of ${project.redundancyTarget}. Run "Auto-place gateways" with redundancy ${project.redundancyTarget}.`,
    });
  }
  if (r.status === 'ok') {
    const need = Math.max(link.uplink.minSf ?? 12, link.downlink.minSf ?? 12) as SpreadingFactor;
    if (need < r.sf) {
      const toaNew = timeOnAir({ sf: need, bwKHz: project.phy.bandwidthKHz, codingRate: project.phy.codingRate, payloadBytes: project.phy.payloadBytes }).totalMs;
      out.push({
        kind: 'sf',
        text: `Can drop ${n.name} from SF${r.sf} to SF${need} and still keep ≥ ${fade} dB margin (ToA ${link.toaMs.toFixed(0)} → ${toaNew.toFixed(0)} ms, better battery life).`,
        apply: { deviceId: n.id, patch: { sf: need } },
      });
    }
    return out;
  }

  // 1. Spreading factor
  const ulNeed = link.uplink.minSf;
  const dlNeed = link.downlink.minSf;
  if (ulNeed && dlNeed) {
    const need = Math.max(ulNeed, dlNeed) as SpreadingFactor;
    if (need > r.sf && need <= sfMaxAllowed) {
      const gain = SNR_FLOOR_DB[r.sf] - SNR_FLOOR_DB[need];
      const toaNew = timeOnAir({ sf: need, bwKHz: project.phy.bandwidthKHz, codingRate: project.phy.codingRate, payloadBytes: project.phy.payloadBytes }).totalMs;
      out.push({
        kind: 'sf',
        gainDb: gain,
        text: `Switch ${n.name} from SF${r.sf} to SF${need} (+${gain.toFixed(1)} dB sensitivity; ToA ${link.toaMs.toFixed(0)} → ${toaNew.toFixed(0)} ms).`,
        apply: { deviceId: n.id, patch: { sf: need } },
      });
    }
  } else {
    const atMax = computeLink(scene, gwEntry.ep, nodeEp, project.phy, sfMaxAllowed, false);
    const deficit = fade - Math.min(atMax.uplink.marginDb, atMax.downlink.marginDb);
    out.push({ kind: 'info', text: `Even SF${sfMaxAllowed} is ${deficit.toFixed(1)} dB short of the ${fade} dB fade-margin target.` });
  }

  // 2. Rotate the serving (or any) directional gateway
  for (const g of ev.gatewayEps) {
    const prof = profileFor(profiles, g.device.profileId);
    if (!prof || !isDirectional(prof.pattern)) continue;
    const toward = Math.round(bearingDeg(g.device.pos, n.pos) / 5) * 5;
    const delta = wrap180(toward - g.device.headingDeg);
    if (Math.abs(delta) < 5) continue;
    // Try the full turn, then half-turn compromise; keep the first that does not break other nodes.
    for (const frac of [1, 0.5]) {
      const heading = wrap360(g.device.headingDeg + Math.round((delta * frac) / 5) * 5);
      const ep = { ...g.ep, headingDeg: heading };
      const newM = marginFor(scene, ep, nodeEp, project, r.sf);
      const cur = marginFor(scene, g.ep, nodeEp, project, r.sf);
      if (newM - cur < 1) continue;
      const broken = brokenOthers(project, profiles, ev, g.device.id, ep, n.id);
      if (broken.length) continue;
      const d = wrap180(heading - g.device.headingDeg);
      out.push({
        kind: 'rotateGateway',
        gainDb: newM - cur,
        text: `Rotate ${g.device.name} by ${Math.abs(d).toFixed(0)}° ${d > 0 ? 'clockwise' : 'counter-clockwise'} toward ${target} (+${(newM - cur).toFixed(1)} dB, heading ${heading}°).`,
        apply: { deviceId: g.device.id, patch: { headingDeg: heading } },
      });
      break;
    }
  }

  // 3. Rotate the node antenna if it is directional
  if (isDirectional(nodeProf.pattern)) {
    const toward = Math.round(bearingDeg(n.pos, gwDev.pos) / 5) * 5;
    const ep = { ...nodeEp, headingDeg: toward };
    const newM = marginFor(scene, gwEntry.ep, ep, project, r.sf);
    const cur = Math.min(link.uplink.marginDb, link.downlink.marginDb);
    if (newM - cur >= 1) {
      out.push({
        kind: 'rotateNode',
        gainDb: newM - cur,
        text: `Re-orient ${n.name}'s antenna to ${toward}° (facing ${gwDev.name}) (+${(newM - cur).toFixed(1)} dB).`,
        apply: { deviceId: n.id, patch: { headingDeg: toward } },
      });
    }
  }

  // 4. Node TX power headroom (uplink-limited links only)
  const comp = ev.compliance.find((c) => c.device.id === n.id)?.result;
  const curTx = n.txPowerDbm ?? nodeProf.txPowerDbm;
  if (comp && link.weaker === 'uplink') {
    const hw = Math.min(comp.maxTxPowerDbm, 22); // typical SX126x PA max
    const needDb = fade - link.uplink.marginDb;
    if (hw > curTx + 0.5) {
      const newTx = Math.min(hw, curTx + Math.ceil(needDb));
      out.push({
        kind: 'txPower',
        gainDb: newTx - curTx,
        text: `Raise ${n.name} TX power ${curTx} → ${newTx} dBm (+${(newTx - curTx).toFixed(1)} dB UL), still within ${comp.limitType} ${comp.limitDbm} dBm.`,
        apply: { deviceId: n.id, patch: { txPowerDbm: newTx } },
      });
    }
  }

  // 5. Relocate the serving gateway toward the node
  const relocate = findRelocation(project, profiles, ev, gwEntry, n, nodeEp, r.sf);
  if (relocate) out.push(relocate);

  // 6. Dominant obstacle
  const items = [
    ...link.obstacles.walls.map((w) => ({ name: `${w.materialName} wall`, loss: w.lossDb, extra: w.multiplier > 1.05 ? ` (grazing ${w.grazingDeg.toFixed(0)}°, ×${w.multiplier.toFixed(2)})` : '' })),
    ...link.obstacles.zones.map((z) => ({ name: `zone "${z.name}"`, loss: z.lossDb, extra: z.lengthM ? ` over ${z.lengthM.toFixed(1)} m` : '' })),
  ].sort((a, b) => b.loss - a.loss);
  if (items[0] && items[0].loss >= 10) {
    out.push({ kind: 'obstacle', text: `Largest single loss: ${items[0].name}${items[0].extra} costs ${items[0].loss.toFixed(1)} dB — consider a gateway/antenna on the far side.` });
  }
  if (link.slabs) out.push({ kind: 'obstacle', text: `${link.slabs} floor slab(s) add ${link.slabLossDb.toFixed(0)} dB — a gateway on floor ${n.floor} removes this.` });

  if (link.weaker === 'uplink' && link.downlink.marginDb - link.uplink.marginDb > 3) {
    out.push({ kind: 'info', text: `Uplink is ${(link.downlink.marginDb - link.uplink.marginDb).toFixed(1)} dB weaker than downlink — raising gateway TX power will not help this node.` });
  }
  if (!out.some((s) => s.kind === 'sf' || s.kind === 'rotateGateway' || s.kind === 'relocate' || s.kind === 'txPower')) {
    out.push({ kind: 'addGateway', text: `Add a gateway near ${target} (≈${(link.distance2dM / 2).toFixed(0)} m from ${gwDev.name}).` });
  }
  return out;
}

/** Nodes currently meeting target (served by `gwId`) that would fail with the modified gateway. */
function brokenOthers(project: Project, profiles: DeviceProfile[], ev: Evaluation, gwId: string, modified: Endpoint, exceptId: string): string[] {
  const fade = project.phy.fadeMarginDb;
  const broken: string[] = [];
  for (const o of ev.nodes) {
    if (o.node.id === exceptId || o.status !== 'ok' || o.gatewayId !== gwId) continue;
    const prof = profileFor(profiles, o.node.profileId);
    if (!prof) continue;
    const ep = endpointFromDevice(o.node, prof, ev.scene.ppm);
    // A node is fine if *any* gateway (with the modification applied) still serves it.
    let best = -Infinity;
    for (const g of ev.gatewayEps) best = Math.max(best, marginFor(ev.scene, g.device.id === gwId ? modified : g.ep, ep, project, o.sf));
    if (best < fade) broken.push(o.node.name);
  }
  return broken;
}

function findRelocation(
  project: Project,
  profiles: DeviceProfile[],
  ev: Evaluation,
  gw: { device: Device; ep: Endpoint },
  n: Device,
  nodeEp: Endpoint,
  sf: SpreadingFactor,
): Suggestion | null {
  const fade = project.phy.fadeMarginDb;
  const ppm = ev.scene.ppm;
  const target = zoneNameAt(project, n.pos) ?? n.name;
  for (const f of [0.15, 0.25, 0.35, 0.5, 0.65]) {
    const pos = lerp(gw.device.pos, n.pos, f);
    const ep: Endpoint = { ...gw.ep, pos: { x: pos.x / ppm, y: pos.y / ppm } };
    const m = marginFor(ev.scene, ep, nodeEp, project, sf);
    if (m < fade) continue;
    if (brokenOthers(project, profiles, ev, gw.device.id, ep, n.id).length) continue;
    const moveM = dist(gw.device.pos, pos) / ppm;
    return {
      kind: 'relocate',
      text: `Relocate ${gw.device.name} ~${moveM.toFixed(0)} m toward ${target} (margin → ${m.toFixed(1)} dB; all other nodes stay ≥ ${fade} dB).`,
      apply: { deviceId: gw.device.id, patch: { pos: { x: Math.round(pos.x), y: Math.round(pos.y) } } },
    };
  }
  return null;
}
