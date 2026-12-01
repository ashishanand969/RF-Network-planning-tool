/** Built-in sample: 120 m × 80 m distribution-centre warehouse with office block, cold room, racking bays and docks. */
import type { Device, Project, Vec2, Wall, Zone } from './types';
import { newProject } from './defaults';

const W = 1200;
const H = 800;
const PPM = 10; // 10 px = 1 m → 120 m × 80 m distribution centre

type Seg = [number, number, number, number, string];

// Accepted wall layer (plan pixels). Doorway gaps are left open on purpose.
const SEGS: Seg[] = [
  // exterior concrete shell (gaps at docks: 300–380, 500–580, 700–780 on the south wall)
  [40, 40, 1160, 40, 'concrete'],
  [1160, 40, 1160, 760, 'concrete'],
  [40, 760, 40, 40, 'concrete'],
  [40, 760, 300, 760, 'concrete'],
  [380, 760, 500, 760, 'concrete'],
  [580, 760, 700, 760, 'concrete'],
  [780, 760, 1160, 760, 'concrete'],
  // dock roller doors (metal)
  [300, 760, 380, 760, 'metal'],
  [500, 760, 580, 760, 'metal'],
  // office block (brick shell, door gap 170–210 on south wall)
  [360, 40, 360, 280, 'brick'],
  [40, 280, 170, 280, 'brick'],
  [210, 280, 360, 280, 'brick'],
  [170, 280, 210, 280, 'wood'],
  // office partitions
  [200, 40, 200, 150, 'drywall'],
  [200, 190, 200, 280, 'drywall'],
  [200, 160, 360, 160, 'glass'],
  // electrical room (reinforced, metal door)
  [200, 620, 200, 760, 'reinforced'],
  [40, 620, 160, 620, 'reinforced'],
  [160, 620, 200, 620, 'metal'],
];

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

// [name, type, polygon, value override] — dense pallet racking ≈ 1.5 dB/m, insulated cold room panels ≈ 25 dB
const ZONES: Array<[string, string, Vec2[], number | undefined]> = [
  ['Cold Room', 'cold', rect(860, 40, 1160, 300), 25],
  ['Bay 1 racking', 'racking', rect(420, 330, 1100, 370), 1.5],
  ['Bay 2 racking', 'racking', rect(420, 420, 1100, 460), 1.5],
  ['Bay 3 racking', 'racking', rect(420, 510, 1100, 550), 1.5],
  ['Bay 4 racking', 'racking', rect(420, 600, 1100, 640), 1.5],
  ['Press Line machinery', 'machinery', rect(80, 340, 300, 560), undefined],
];

export function sampleSvg(): string {
  const lines = SEGS.map(([x1, y1, x2, y2, m]) => {
    const w = m === 'concrete' || m === 'reinforced' ? 10 : m === 'brick' ? 7 : m === 'metal' ? 6 : m === 'glass' ? 3 : 4;
    const col = m === 'glass' ? '#4b7fa3' : m === 'metal' ? '#3f3f3f' : m === 'wood' ? '#6b4a2b' : '#1f2937';
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="${w}" stroke-linecap="square"/>`;
  }).join('');
  const racks = [330, 420, 510, 600]
    .map(
      (y, i) =>
        `<rect x="420" y="${y}" width="680" height="40" fill="url(#hatch)" stroke="#9ca3af" stroke-width="1"/>` +
        `<text x="430" y="${y + 26}" font-size="14" fill="#6b7280" font-family="sans-serif">BAY ${i + 1} — HIGH-BAY RACKING</text>`,
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><pattern id="hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="10" stroke="#d1d5db" stroke-width="3"/></pattern></defs>
<rect width="${W}" height="${H}" fill="#fafaf9"/>
<rect x="860" y="40" width="300" height="260" fill="#ecfeff" stroke="#67a3b0" stroke-width="1.5" stroke-dasharray="8 6"/>
<rect x="80" y="340" width="220" height="220" fill="#fef2f2" stroke="#d4a5a5" stroke-width="1" stroke-dasharray="6 6"/>
${racks}
${lines}
<g font-family="sans-serif" fill="#374151" font-size="16">
<text x="60" y="100">OFFICE A</text><text x="230" y="100">OFFICE B</text><text x="230" y="220">MEETING</text>
<text x="900" y="170">COLD ROOM (−18 °C)</text><text x="110" y="460">PRESS LINE</text>
<text x="60" y="700">ELEC.</text><text x="320" y="745" font-size="12">DOCK 1</text><text x="520" y="745" font-size="12">DOCK 2</text><text x="720" y="745" font-size="12">DOCK 3</text>
<text x="520" y="300" font-size="20" fill="#9ca3af">WAREHOUSE FLOOR — 120 m × 80 m</text>
</g>
<g stroke="#111827" stroke-width="2"><line x1="40" y1="785" x2="240" y2="785"/><line x1="40" y1="778" x2="40" y2="792"/><line x1="240" y1="778" x2="240" y2="792"/></g>
<text x="250" y="790" font-family="sans-serif" font-size="12" fill="#111827">20 m</text>
</svg>`;
}

export function sampleSvgDataUrl(): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sampleSvg())}`;
}

function node(id: string, name: string, x: number, y: number, extra: Partial<Device> = {}): Device {
  return {
    id,
    name,
    role: 'node',
    pos: { x, y },
    heightM: 1.5,
    floor: 0,
    headingDeg: 0,
    downtiltDeg: 0,
    profileId: 'nrf-s100',
    sf: 7,
    ...extra,
  };
}

export function sampleWarehouse(): Project {
  const p = newProject('indoor', 'Sample — Warehouse IN865 (1 central gateway)');
  p.image = { src: sampleSvgDataUrl(), width: W, height: H, fileName: 'sample-warehouse.svg' };
  p.pixelsPerMeter = PPM;
  p.calibrationDone = true;
  p.walls = SEGS.map(([x1, y1, x2, y2, m], i): Wall => ({ id: `w${i + 1}`, a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, materialId: m }));
  p.zones = ZONES.map(([name, typeId, polygon, valueOverride], i): Zone => ({ id: `z${i + 1}`, name, typeId, polygon, valueOverride }));
  // Mezzanine (floor 1) above the north half: no separate image, two drywall office pods.
  p.floors = [{ floor: 1, name: 'Mezzanine (F1)', image: null, scale: 1, offsetPx: { x: 0, y: 0 } }];
  const pod = (x0: number, y0: number, x1: number, y1: number, k: string): Wall[] => [
    { id: `m${k}1`, a: { x: x0, y: y0 }, b: { x: x1, y: y0 }, materialId: 'drywall', floor: 1 },
    { id: `m${k}2`, a: { x: x1, y: y0 }, b: { x: x1, y: y1 }, materialId: 'drywall', floor: 1 },
    { id: `m${k}3`, a: { x: x0, y: y1 }, b: { x: x0 + (x1 - x0) * 0.4, y: y1 }, materialId: 'drywall', floor: 1 },
    { id: `m${k}4`, a: { x: x0, y: y0 }, b: { x: x0, y: y1 }, materialId: 'glass', floor: 1 },
  ];
  p.walls.push(...pod(620, 80, 780, 220, 'a'), ...pod(420, 80, 580, 220, 'b'));
  p.devices = [
    {
      id: 'gw1',
      name: 'Gateway 1',
      role: 'gateway',
      pos: { x: 300, y: 210 },
      heightM: 3.5,
      floor: 0,
      headingDeg: 0,
      downtiltDeg: 0,
      profileId: 'nrf-gw8-omni',
    },
    node('n1', 'Node 1 — Bay 1 west', 460, 395),
    node('n2', 'Node 2 — Bay 2 mid', 760, 490),
    node('n3', 'Node 3 — Bay 3 east', 1080, 580),
    node('n4', 'Node 4 — Cold Room', 1060, 160, { sf: 7 }),
    node('n5', 'Node 5 — Dock 2', 540, 730),
    node('n6', 'Node 6 — Electrical room', 110, 700, { heightM: 2 }),
    node('n7', 'Node 7 — Press line', 190, 450),
    node('n8', 'Node 8 — SE corner', 1130, 735),
    node('n9', 'Node 9 — Office A', 110, 110, { profileId: 'nrf-w2' }),
    node('n10', 'Node 10 — Mezzanine (floor 1)', 700, 150, { floor: 1, sf: 9 }),
  ];
  return p;
}

/** Variant used by the scenario-compare demo: two sector gateways on the east and west walls. */
export function sampleWarehouseTwoSectors(): Project {
  const p = sampleWarehouse();
  p.name = 'Sample — Warehouse IN865 (2 edge sector gateways)';
  p.devices = p.devices.filter((d) => d.role === 'node');
  p.devices.unshift(
    { id: 'gw1', name: 'Gateway 1 (west)', role: 'gateway', pos: { x: 60, y: 300 }, heightM: 6, floor: 0, headingDeg: 90, downtiltDeg: 5, profileId: 'nrf-gw8-sector' },
    { id: 'gw2', name: 'Gateway 2 (east)', role: 'gateway', pos: { x: 1140, y: 480 }, heightM: 6, floor: 0, headingDeg: 270, downtiltDeg: 5, profileId: 'nrf-gw8-sector' },
  );
  return p;
}
