import { useApp } from '../state/store';
import { Badge, Btn, fmt, NumberField, Row, Section, Select } from './ui';
import type { Device, SpreadingFactor } from '../lib/types';
import { SPREADING_FACTORS } from '../lib/lora';
import type { LinkResult } from '../lib/propagation';
import { dist } from '../lib/geometry';
import PolarPlot from './PolarPlot';

export default function Inspector() {
  const { project, update, selection, setSelection, profiles, evaluation } = useApp();
  if (!selection) {
    return (
      <div className="p-4 text-xs text-slate-400">
        <p>Select a gateway, node, wall or zone on the plan to edit it.</p>
        <ul className="mt-3 space-y-1 text-[11px] text-slate-500">
          <li>
            <b>V</b> select · <b>W</b> wall (45° snap, Shift = free) · <b>Z</b> rect zone · <b>P</b> polygon zone
          </li>
          <li>
            <b>G</b> gateway · <b>N</b> node · <b>S</b> scale line · <b>R</b> rotate selected 15°
          </li>
          <li>Alt+click wall = split · Del = delete · Esc/Enter/double-click = finish · ⌘Z / ⇧⌘Z undo/redo</li>
        </ul>
      </div>
    );
  }
  const patchDevice = (id: string, patch: Partial<Device>) => update((p) => ({ ...p, devices: p.devices.map((d) => (d.id === id ? { ...d, ...patch } : d)) }));

  if (selection.kind === 'device') {
    const d = project.devices.find((x) => x.id === selection.id);
    if (!d) return null;
    const prof = profiles.find((p) => p.id === d.profileId);
    const res = evaluation?.nodes.find((r) => r.node.id === d.id);
    const comp = evaluation?.compliance.find((c) => c.device.id === d.id)?.result;
    return (
      <div>
        <Section title={d.role === 'gateway' ? 'Gateway' : 'Sensor node'} right={<Btn variant="danger" onClick={() => { update((p) => ({ ...p, devices: p.devices.filter((x) => x.id !== d.id) })); setSelection(null); }}>Delete</Btn>}>
          <input className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs" value={d.name} onChange={(e) => patchDevice(d.id, { name: e.target.value })} />
          <Row label="Device / antenna profile">
            <Select width="w-48" value={d.profileId} options={profiles.filter((p) => p.role === 'any' || p.role === d.role).map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => patchDevice(d.id, { profileId: v })} />
          </Row>
          <Row label="Azimuth heading">
            <NumberField value={d.headingDeg} min={0} max={360} step={5} unit="°" onChange={(v) => patchDevice(d.id, { headingDeg: v % 360 })} />
          </Row>
          <Row label="Downtilt (+ = down)">
            <NumberField value={d.downtiltDeg} min={-45} max={90} step={1} unit="°" onChange={(v) => patchDevice(d.id, { downtiltDeg: v })} />
          </Row>
          <Row label="Mounting height">
            <NumberField value={d.heightM} min={0} max={300} step={0.5} unit="m" onChange={(v) => patchDevice(d.id, { heightM: v })} />
          </Row>
          <Row label="Floor (0 = ground)">
            <NumberField value={d.floor} min={-5} max={100} integer unit="" onChange={(v) => patchDevice(d.id, { floor: v })} />
          </Row>
          <Row label={`TX power (profile ${prof?.txPowerDbm ?? '?'} dBm)`}>
            <NumberField value={d.txPowerDbm ?? prof?.txPowerDbm ?? 14} min={-10} max={36} step={1} unit="dBm" onChange={(v) => patchDevice(d.id, { txPowerDbm: v })} />
          </Row>
          {d.role === 'node' && (
            <Row label="Spreading factor">
              <Select width="w-20" value={d.sf ?? project.phy.planningSf} options={SPREADING_FACTORS.map((s) => ({ value: s, label: `SF${s}` }))} onChange={(v) => patchDevice(d.id, { sf: v as SpreadingFactor })} />
            </Row>
          )}
          <p className="text-[10px] text-slate-500">
            Position {fmt(d.pos.x / (project.pixelsPerMeter ?? 1), 1)} m, {fmt(d.pos.y / (project.pixelsPerMeter ?? 1), 1)} m
          </p>
        </Section>
        {prof && (
          <Section title="Antenna pattern (oriented)">
            <PolarPlot pattern={prof.pattern} headingDeg={d.headingDeg} downtiltDeg={d.downtiltDeg} size={150} />
            <p className="text-[10px] text-slate-500">{prof.file.provides.join(' · ')}</p>
          </Section>
        )}
        {comp && (
          <Section title={`Regulatory (${project.regulatory.region})`} right={<Badge tone={comp.compliant ? 'ok' : 'bad'}>{comp.compliant ? 'COMPLIANT' : 'VIOLATION'}</Badge>}>
            <div className="num grid grid-cols-2 gap-x-2 text-[11px]">
              <span>EIRP</span>
              <span className="text-right">{fmt(comp.eirpDbm, 2)} dBm</span>
              <span>ERP (EIRP − 2.15)</span>
              <span className="text-right">{fmt(comp.erpDbm, 2)} dBm</span>
              <span>Limit</span>
              <span className="text-right">
                {comp.limitDbm} dBm {comp.limitType}
              </span>
              <span>Headroom</span>
              <span className={`text-right ${comp.headroomDb < 0 ? 'text-red-400' : ''}`}>{fmt(comp.headroomDb, 2)} dB</span>
              {comp.dutyCycleUsed !== undefined && (
                <>
                  <span>Duty cycle used</span>
                  <span className="text-right">
                    {(comp.dutyCycleUsed * 100).toFixed(3)} % / {comp.dutyCycleLimit === null ? 'n/a' : `${(comp.dutyCycleLimit * 100).toFixed(1)} %`}
                  </span>
                </>
              )}
            </div>
            {comp.warnings.map((w) => (
              <p key={w} className="rounded bg-red-950/50 px-2 py-1 text-[11px] text-red-300">
                ⚠ {w}
              </p>
            ))}
          </Section>
        )}
        {res?.link && <LinkBreakdown link={res.link} gatewayName={res.gatewayName} redundancy={res.redundancy} target={project.redundancyTarget} fade={project.phy.fadeMarginDb} />}
        {d.role === 'gateway' && evaluation && (
          <Section title="Nodes served">
            {evaluation.nodes
              .filter((r) => r.gatewayId === d.id)
              .map((r) => (
                <div key={r.node.id} className="flex justify-between text-[11px]">
                  <button type="button" className="truncate text-left hover:text-sky-300" onClick={() => setSelection({ kind: 'device', id: r.node.id })}>
                    {r.node.name}
                  </button>
                  <span className="num">{fmt(r.link?.uplink.marginDb)} dB</span>
                </div>
              ))}
          </Section>
        )}
      </div>
    );
  }

  if (selection.kind === 'wall') {
    const w = project.walls.find((x) => x.id === selection.id);
    if (!w) return null;
    const m = project.materials.find((x) => x.id === w.materialId);
    const ppm = project.pixelsPerMeter ?? 1;
    return (
      <Section title={w.draft ? 'Draft wall (not yet used)' : 'Wall'} right={<Btn variant="danger" onClick={() => { update((p) => ({ ...p, walls: p.walls.filter((x) => x.id !== w.id) })); setSelection(null); }}>Delete</Btn>}>
        <Row label="Material">
          <Select value={w.materialId} options={project.materials.map((mm) => ({ value: mm.id, label: `${mm.name} (${mm.lossDb} dB)` }))} onChange={(v) => update((p) => ({ ...p, walls: p.walls.map((x) => (x.id === w.id ? { ...x, materialId: v } : x)) }))} />
        </Row>
        <Row label="Loss override (blank = material)">
          <NumberField value={w.lossOverrideDb ?? m?.lossDb ?? 0} min={0} max={60} step={0.5} unit="dB" onChange={(v) => update((p) => ({ ...p, walls: p.walls.map((x) => (x.id === w.id ? { ...x, lossOverrideDb: v } : x)) }))} />
        </Row>
        <p className="text-[11px] text-slate-400">
          Length {fmt(dist(w.a, w.b) / ppm, 2)} m · {m?.thick ? 'thick (grazing penalty applies)' : 'thin'}
        </p>
        <div className="flex gap-1">
          {w.draft && <Btn variant="primary" onClick={() => update((p) => ({ ...p, walls: p.walls.map((x) => (x.id === w.id ? { ...x, draft: false } : x)) }))}>Accept</Btn>}
          {w.lossOverrideDb !== undefined && <Btn onClick={() => update((p) => ({ ...p, walls: p.walls.map((x) => (x.id === w.id ? { ...x, lossOverrideDb: undefined } : x)) }))}>Reset to material</Btn>}
        </div>
        <p className="text-[10px] text-slate-500">Drag endpoints to edit (vertex snap) · Alt+click to split.</p>
      </Section>
    );
  }

  const z = project.zones.find((x) => x.id === selection.id);
  if (!z) return null;
  const t = project.zoneTypes.find((x) => x.id === z.typeId);
  return (
    <Section title="Obstacle zone" right={<Btn variant="danger" onClick={() => { update((p) => ({ ...p, zones: p.zones.filter((x) => x.id !== z.id) })); setSelection(null); }}>Delete</Btn>}>
      <input className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs" value={z.name} onChange={(e) => update((p) => ({ ...p, zones: p.zones.map((x) => (x.id === z.id ? { ...x, name: e.target.value } : x)) }))} />
      <Row label="Zone type">
        <Select value={z.typeId} options={project.zoneTypes.map((zt) => ({ value: zt.id, label: zt.name }))} onChange={(v) => update((p) => ({ ...p, zones: p.zones.map((x) => (x.id === z.id ? { ...x, typeId: v, valueOverride: undefined } : x)) }))} />
      </Row>
      <Row label={t?.mode === 'flat' ? 'Flat loss' : 'Loss per metre'}>
        <NumberField value={z.valueOverride ?? t?.value ?? 0} min={0} max={60} step={0.1} unit={t?.mode === 'flat' ? 'dB' : 'dB/m'} onChange={(v) => update((p) => ({ ...p, zones: p.zones.map((x) => (x.id === z.id ? { ...x, valueOverride: v } : x)) }))} />
      </Row>
      <p className="text-[10px] text-slate-500">{z.polygon.length} vertices · drag to move.</p>
    </Section>
  );
}

function LinkBreakdown({ link, gatewayName, redundancy, target, fade }: { link: LinkResult; gatewayName: string; redundancy: number; target: number; fade: number }) {
  const rows: Array<[string, string, string]> = [
    ['TX power', fmt(link.downlink.txPowerDbm), fmt(link.uplink.txPowerDbm)],
    ['TX antenna gain G(az,el)', fmt(link.downlink.txGainDbi), fmt(link.uplink.txGainDbi)],
    ['TX feed / cable / body', `−${fmt(link.downlink.txFeedLossDb)}`, `−${fmt(link.uplink.txFeedLossDb)}`],
    ['EIRP', fmt(link.downlink.eirpDbm), fmt(link.uplink.eirpDbm)],
    [`Path loss (n=${link.exponent}, ${fmt(link.distance3dM)} m)`, `−${fmt(link.pathLossDb)}`, `−${fmt(link.pathLossDb)}`],
    ['Walls + zones', `−${fmt(link.obstacles.totalDb)}`, `−${fmt(link.obstacles.totalDb)}`],
    [`Floor slabs (${link.slabs})`, `−${fmt(link.slabLossDb)}`, `−${fmt(link.slabLossDb)}`],
    ['RX antenna gain', fmt(link.downlink.rxGainDbi), fmt(link.uplink.rxGainDbi)],
    ['RX feed / cable / body', `−${fmt(link.downlink.rxFeedLossDb)}`, `−${fmt(link.uplink.rxFeedLossDb)}`],
    ['RSSI', fmt(link.downlink.rssiDbm), fmt(link.uplink.rssiDbm)],
    ['SNR', fmt(link.downlink.snrDb), fmt(link.uplink.snrDb)],
    [`Sensitivity SF${link.sf}`, fmt(link.downlink.sensitivityDbm), fmt(link.uplink.sensitivityDbm)],
    ['Link margin', fmt(link.downlink.marginDb), fmt(link.uplink.marginDb)],
    ['Min viable SF', link.downlink.minSf ? `SF${link.downlink.minSf}` : 'none', link.uplink.minSf ? `SF${link.uplink.minSf}` : 'none'],
  ];
  return (
    <>
      <Section title={`Link budget via ${gatewayName}`} right={<Badge tone={redundancy >= target ? 'ok' : 'warn'}>{redundancy}/{target} GW redundancy</Badge>}>
        <table className="num w-full text-[11px]">
          <thead>
            <tr className="text-slate-500">
              <th className="text-left font-normal" />
              <th className={`text-right font-normal ${link.weaker === 'downlink' ? 'text-amber-300' : ''}`}>Downlink</th>
              <th className={`text-right font-normal ${link.weaker === 'uplink' ? 'text-amber-300' : ''}`}>Uplink</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([l, a, b]) => (
              <tr key={l} className={l === 'Link margin' ? 'font-semibold' : ''}>
                <td className="pr-1 text-slate-400">{l}</td>
                <td className="text-right">{a}</td>
                <td className={`text-right ${l === 'Link margin' && link.uplink.marginDb < fade ? 'text-red-400' : ''}`}>{b}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-[10px] text-slate-500">
          Bearing GW→node {fmt(link.bearingGwToNodeDeg, 0)}°, elevation {fmt(link.elevationGwToNodeDeg, 1)}° · ToA {fmt(link.toaMs, 1)} ms · weaker link: <b className="text-amber-300">{link.weaker}</b>
        </p>
      </Section>
      <Section title="Per-obstacle loss along ray">
        {link.obstacles.walls.length + link.obstacles.zones.length === 0 && <p className="text-[11px] text-slate-500">Clear line of sight (no walls/zones crossed).</p>}
        {link.obstacles.walls.map((w, i) => (
          <div key={w.wallId + i} className="num flex justify-between text-[11px]">
            <span>
              {w.materialName} <span className="text-slate-500">θ={fmt(w.grazingDeg, 0)}° ×{fmt(w.multiplier, 2)}</span>
              {w.capped && <span className="text-amber-400"> (capped)</span>}
            </span>
            <span>−{fmt(w.lossDb)} dB</span>
          </div>
        ))}
        {link.obstacles.zones.map((z) => (
          <div key={z.zoneId} className="num flex justify-between text-[11px]">
            <span>
              {z.name} <span className="text-slate-500">{fmt(z.lengthM)} m inside</span>
            </span>
            <span>−{fmt(z.lossDb)} dB</span>
          </div>
        ))}
        {link.obstacles.diffractionCapped && <p className="text-[11px] text-amber-300">Cumulative obstacle loss {fmt(link.obstacles.rawTotalDb)} dB capped to {fmt(link.obstacles.totalDb)} dB (diffraction / flanking paths).</p>}
      </Section>
    </>
  );
}
