/** Default materials, zone types, device profiles and per-environment project presets. */
import type { DeviceProfile, EnvironmentKind, Material, PhySettings, Project, PropagationSettings, ZoneType } from './types';
import { parseAntennaFile, PRESET_PATTERNS } from './antenna';

import omniMsi from '../data/samples/nrf-omni6-collinear.msi?raw';
import sectorCsv from '../data/samples/nrf-sp9-sector.csv?raw';
import pcbJson from '../data/samples/nrf-s100-pcb.json?raw';
import whipS1p from '../data/samples/nrf-w2-whip.s1p?raw';
import cableS2p from '../data/samples/nrf-cbl3-pigtail.s2p?raw';

export const DEFAULT_MATERIALS: Material[] = [
  { id: 'glass', name: 'Glass', lossDb: 2.5, thick: false, color: '#38bdf8' },
  { id: 'drywall', name: 'Drywall / partition', lossDb: 3, thick: false, color: '#a3a3a3' },
  { id: 'wood', name: 'Wooden door', lossDb: 4, thick: false, color: '#b45309' },
  { id: 'brick', name: 'Brick', lossDb: 7, thick: true, color: '#c2410c' },
  { id: 'concrete', name: 'Concrete', lossDb: 12, thick: true, color: '#64748b' },
  { id: 'reinforced', name: 'Reinforced concrete', lossDb: 18, thick: true, color: '#334155' },
  { id: 'metal', name: 'Metal / fire door / panel', lossDb: 25, thick: false, color: '#eab308' },
];

export const DEFAULT_ZONE_TYPES: ZoneType[] = [
  { id: 'racking', name: 'High-bay metal racking', mode: 'perMeter', value: 0.8, color: '#f59e0b' },
  { id: 'cold', name: 'Cold storage / insulated room', mode: 'flat', value: 18, color: '#22d3ee' },
  { id: 'machinery', name: 'Heavy machinery', mode: 'perMeter', value: 0.6, color: '#ef4444' },
  { id: 'foliage', name: 'Foliage / trees', mode: 'perMeter', value: 0.3, color: '#22c55e' },
  { id: 'building', name: 'Building (outdoor obstacle)', mode: 'flat', value: 16, color: '#a855f7' },
  { id: 'custom', name: 'Custom clutter', mode: 'perMeter', value: 0.5, color: '#94a3b8' },
];

const COMPANY = 'Nimbus RF Labs (sample data)';

function fromFile(
  id: string,
  text: string,
  fileName: string,
  base: Omit<DeviceProfile, 'id' | 'pattern' | 'file' | 'name' | 'company'> & { name?: string },
): DeviceProfile {
  const p = parseAntennaFile(text, fileName, 866);
  return {
    id,
    name: base.name ?? p.name ?? fileName,
    company: p.company ?? COMPANY,
    pattern: p.pattern,
    file: p.info,
    ...base,
    builtIn: true,
  };
}

export function builtInProfiles(): DeviceProfile[] {
  const whip = fromFile('nrf-w2', whipS1p, 'nrf-w2-whip.s1p', {
    name: 'NRF-W2 Node + λ/4 whip (S11 file + 2.15 dBi)',
    role: 'node',
    txPowerDbm: 14,
    cableLossDb: 0.2,
    noiseFigureDb: 7,
    bodyLossDb: 2,
  });
  whip.pattern = PRESET_PATTERNS.dipole.pattern;
  whip.file = { ...whip.file, provides: [...whip.file.provides.slice(0, -1), 'Pattern: dipole preset (2.15 dBi) — file has no angles'] };
  const cable = fromFile('nrf-gw8-ext', cableS2p, 'nrf-cbl3-pigtail.s2p', {
    name: 'NRF-GW8 + 3 m pigtail (S21) + 6 dBi omni preset',
    role: 'gateway',
    txPowerDbm: 20,
    cableLossDb: 0,
    noiseFigureDb: 6,
    bodyLossDb: 0,
  });
  cable.pattern = PRESET_PATTERNS.collinear6.pattern;
  cable.file = { ...cable.file, provides: [...cable.file.provides.slice(0, -1), 'Pattern: collinear 6 dBi preset'] };
  return [
    fromFile('nrf-gw8-omni', omniMsi, 'nrf-omni6-collinear.msi', {
      name: 'NRF-GW8 Gateway + OMNI6 collinear (.msi)',
      role: 'gateway',
      txPowerDbm: 20,
      cableLossDb: 1.0,
      noiseFigureDb: 6,
      bodyLossDb: 0,
    }),
    fromFile('nrf-gw8-sector', sectorCsv, 'nrf-sp9-sector.csv', {
      name: 'NRF-GW8 Gateway + SP9 sector patch (.csv)',
      role: 'gateway',
      txPowerDbm: 20,
      cableLossDb: 1.0,
      noiseFigureDb: 6,
      bodyLossDb: 0,
    }),
    cable,
    fromFile('nrf-s100', pcbJson, 'nrf-s100-pcb.json', {
      name: 'NRF-S100 Sensor, PCB antenna (.json)',
      role: 'node',
      txPowerDbm: 14,
      cableLossDb: 0,
      noiseFigureDb: 7,
      bodyLossDb: 3,
    }),
    whip,
    {
      id: 'generic-node-iso',
      name: 'Generic node (0 dBi isotropic)',
      company: 'Generic',
      role: 'node',
      pattern: PRESET_PATTERNS.isotropic.pattern,
      file: { kind: 'preset', provides: ['Isotropic 0 dBi'], warnings: [] },
      txPowerDbm: 14,
      cableLossDb: 0,
      noiseFigureDb: 7,
      bodyLossDb: 3,
      builtIn: true,
    },
  ];
}

export const DEFAULT_PHY: PhySettings = {
  bandwidthKHz: 125,
  codingRate: 1,
  payloadBytes: 20,
  preambleSymbols: 8,
  explicitHeader: true,
  crc: true,
  planningSf: 10,
  fadeMarginDb: 12,
  uplinksPerHour: 4,
  sfMin: 7,
  sfMax: 12,
};

export function propagationFor(env: EnvironmentKind): PropagationSettings {
  if (env === 'outdoor') {
    return {
      model: 'twoRayBreakpoint',
      exponentClean: 2.0,
      exponentBulk: 2.7,
      slabLossDb: 15,
      floorHeightM: 4,
      grazingCap: 1.5,
      perObstacleCapDb: 38,
      totalObstacleCapDb: 55,
    };
  }
  return {
    model: 'logDistance',
    exponentClean: env === 'hybrid' ? 2.2 : 2.1,
    exponentBulk: 3.0,
    slabLossDb: 15,
    floorHeightM: 4,
    grazingCap: 2.0,
    perObstacleCapDb: 38,
    totalObstacleCapDb: 60,
  };
}

export function defaultGatewayHeight(env: EnvironmentKind): number {
  return env === 'outdoor' ? 15 : env === 'hybrid' ? 8 : 4;
}

export function newProject(env: EnvironmentKind, name = 'Untitled deployment'): Project {
  return {
    name,
    environment: env,
    image: null,
    pixelsPerMeter: null,
    walls: [],
    zones: [],
    devices: [],
    materials: DEFAULT_MATERIALS.map((m) => ({ ...m })),
    zoneTypes: DEFAULT_ZONE_TYPES.map((z) => ({ ...z })),
    phy: { ...DEFAULT_PHY },
    propagation: propagationFor(env),
    regulatory: { region: 'IN865', categoryId: 'in-tracking' },
    optimization: 'range',
    calibrationDone: false,
    referenceNodeProfileId: 'nrf-s100',
    referenceNodeHeightM: 1.5,
    redundancyTarget: 1,
  };
}

let counter = 0;
export const uid = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;
