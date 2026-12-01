/** Engineering report export (JSON + CSV). */
import type { DeviceProfile, Project } from './types';
import type { Evaluation } from './analysis';
import { REGIONS, getCategory } from './regulatory';
import { codingRateLabel } from './lora';

export function buildReport(project: Project, profiles: DeviceProfile[], ev: Evaluation, coverage: number | null) {
  const cat = getCategory(project.regulatory.region, project.regulatory.categoryId);
  return {
    generatedAt: new Date().toISOString(),
    project: project.name,
    environment: project.environment,
    region: { id: project.regulatory.region, name: REGIONS[project.regulatory.region].name, category: cat.name, limit: `${cat.limitDbm} dBm ${cat.limitType}` },
    scale: { pixelsPerMeter: project.pixelsPerMeter },
    phy: { ...project.phy, codingRate: codingRateLabel(project.phy.codingRate) },
    propagation: { ...project.propagation, effectiveExponent: ev.scene.n, frequencyMHz: ev.scene.freqMHz },
    redundancyTarget: project.redundancyTarget,
    areaCoverageFraction: coverage,
    devices: project.devices.map((d) => ({ ...d, profile: profiles.find((p) => p.id === d.profileId)?.name })),
    compliance: ev.compliance.map((c) => ({ device: c.device.name, ...c.result })),
    nodes: ev.nodes.map((r) => ({
      node: r.node.name,
      gateway: r.gatewayName,
      status: r.status,
      sf: r.sf,
      redundancy: r.redundancy,
      distanceM: r.link?.distance3dM,
      pathLossDb: r.link?.pathLossDb,
      obstacleLossDb: r.link?.obstacles.totalDb,
      slabLossDb: r.link?.slabLossDb,
      gwGainDbi: r.link?.gwGainDbi,
      nodeGainDbi: r.link?.nodeGainDbi,
      uplinkRssiDbm: r.link?.uplink.rssiDbm,
      uplinkSnrDb: r.link?.uplink.snrDb,
      uplinkMarginDb: r.link?.uplink.marginDb,
      downlinkRssiDbm: r.link?.downlink.rssiDbm,
      downlinkMarginDb: r.link?.downlink.marginDb,
      minViableSfUplink: r.link?.uplink.minSf,
      toaMs: r.link?.toaMs,
      walls: r.link?.obstacles.walls.map((w) => ({ material: w.materialName, grazingDeg: w.grazingDeg, multiplier: w.multiplier, lossDb: w.lossDb })),
      zones: r.link?.obstacles.zones,
      suggestions: r.suggestions.map((s) => s.text),
    })),
    walls: project.walls.filter((w) => !w.draft),
    zones: project.zones,
  };
}

const csvCell = (v: unknown): string => {
  const s = v === undefined || v === null ? '' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function nodesCsv(ev: Evaluation): string {
  const head = ['node', 'gateway', 'status', 'sf', 'redundancy', 'distance_m', 'path_loss_db', 'obstacle_loss_db', 'slab_loss_db', 'gw_gain_dbi', 'node_gain_dbi', 'ul_rssi_dbm', 'ul_snr_db', 'ul_margin_db', 'dl_rssi_dbm', 'dl_margin_db', 'min_sf_ul', 'toa_ms', 'top_suggestion'];
  const rows = ev.nodes.map((r) => [
    r.node.name,
    r.gatewayName,
    r.status,
    r.sf,
    r.redundancy,
    r.link?.distance3dM,
    r.link?.pathLossDb,
    r.link?.obstacles.totalDb,
    r.link?.slabLossDb,
    r.link?.gwGainDbi,
    r.link?.nodeGainDbi,
    r.link?.uplink.rssiDbm,
    r.link?.uplink.snrDb,
    r.link?.uplink.marginDb,
    r.link?.downlink.rssiDbm,
    r.link?.downlink.marginDb,
    r.link?.uplink.minSf ?? 'none',
    r.link?.toaMs,
    r.suggestions[0]?.text,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
}

export function download(name: string, content: string | Blob, mime = 'application/octet-stream'): void {
  const blob = typeof content === 'string' ? new Blob([content], { type: mime }) : content;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
