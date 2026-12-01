import { useApp } from '../state/store';
import { NumberField, Row, Section, Select } from './ui';
import { REGIONS, getCategory, eirpFromErp } from '../lib/regulatory';
import { BANDWIDTHS, CODING_RATES, SPREADING_FACTORS, codingRateLabel, sensitivityDbm, timeOnAir } from '../lib/lora';
import type { BandwidthKHz, CodingRate, PhySettings, PropagationSettings, RegionId, SpreadingFactor } from '../lib/types';

export default function SettingsPanel() {
  const { project, update, cellM, setCellM } = useApp();
  const setPhy = (patch: Partial<PhySettings>) => update((p) => ({ ...p, phy: { ...p.phy, ...patch } }));
  const setProp = (patch: Partial<PropagationSettings>) => update((p) => ({ ...p, propagation: { ...p.propagation, ...patch } }));
  const region = REGIONS[project.regulatory.region];
  const cat = getCategory(project.regulatory.region, project.regulatory.categoryId);
  const toa = timeOnAir({ sf: project.phy.planningSf, bwKHz: project.phy.bandwidthKHz, codingRate: project.phy.codingRate, payloadBytes: project.phy.payloadBytes, preambleSymbols: project.phy.preambleSymbols, explicitHeader: project.phy.explicitHeader, crc: project.phy.crc });

  return (
    <div>
      <Section title="Regulatory band">
        <Row label="Region">
          <Select
            width="w-44"
            value={project.regulatory.region}
            options={(Object.keys(REGIONS) as RegionId[]).map((r) => ({ value: r, label: REGIONS[r].name }))}
            onChange={(r) => update((p) => ({ ...p, regulatory: { region: r, categoryId: REGIONS[r].categories[0].id } }))}
          />
        </Row>
        <Row label="Device category">
          <Select width="w-44" value={project.regulatory.categoryId} options={region.categories.map((c) => ({ value: c.id, label: c.name }))} onChange={(c) => update((p) => ({ ...p, regulatory: { ...p.regulatory, categoryId: c } }))} />
        </Row>
        <p className="text-[11px] text-slate-400">
          {cat.notes} {cat.limitType === 'ERP' && `(= ${eirpFromErp(cat.limitDbm).toFixed(2)} dBm EIRP)`} · centre {region.centerFrequencyMHz} MHz
        </p>
      </Section>
      <Section title="LoRa PHY">
        <Row label="Bandwidth">
          <Select width="w-24" value={project.phy.bandwidthKHz} options={BANDWIDTHS.map((b) => ({ value: b, label: `${b} kHz` }))} onChange={(b) => setPhy({ bandwidthKHz: b as BandwidthKHz })} />
        </Row>
        <Row label="Coding rate">
          <Select width="w-24" value={project.phy.codingRate} options={CODING_RATES.map((c) => ({ value: c, label: codingRateLabel(c) }))} onChange={(c) => setPhy({ codingRate: c as CodingRate })} />
        </Row>
        <Row label="Heatmap / planning SF">
          <Select width="w-24" value={project.phy.planningSf} options={SPREADING_FACTORS.map((s) => ({ value: s, label: `SF${s}` }))} onChange={(s) => setPhy({ planningSf: s as SpreadingFactor })} />
        </Row>
        <Row label="Allowed SF range">
          <Select width="w-16" value={project.phy.sfMin} options={SPREADING_FACTORS.map((s) => ({ value: s, label: `${s}` }))} onChange={(s) => setPhy({ sfMin: s as SpreadingFactor })} />
          <span>–</span>
          <Select width="w-16" value={project.phy.sfMax} options={SPREADING_FACTORS.map((s) => ({ value: s, label: `${s}` }))} onChange={(s) => setPhy({ sfMax: s as SpreadingFactor })} />
        </Row>
        {project.phy.sfMin > project.phy.sfMax && <p className="text-[11px] text-red-400">Min SF must be ≤ max SF.</p>}
        <Row label="Payload">
          <NumberField value={project.phy.payloadBytes} min={1} max={222} integer unit="B" onChange={(v) => setPhy({ payloadBytes: v })} />
        </Row>
        <Row label="Preamble symbols">
          <NumberField value={project.phy.preambleSymbols} min={6} max={65535} integer onChange={(v) => setPhy({ preambleSymbols: v })} />
        </Row>
        <Row label="Uplinks per node per hour">
          <NumberField value={project.phy.uplinksPerHour} min={0} max={3600} step={1} onChange={(v) => setPhy({ uplinksPerHour: v })} />
        </Row>
        <Row label="Target fade margin">
          <NumberField value={project.phy.fadeMarginDb} min={0} max={40} unit="dB" onChange={(v) => setPhy({ fadeMarginDb: v })} />
        </Row>
        <table className="num mt-1 w-full text-[10px] text-slate-400">
          <thead>
            <tr>
              <th className="text-left font-normal">SF</th>
              <th className="text-right font-normal">GW sens. (NF 6)</th>
              <th className="text-right font-normal">ToA</th>
            </tr>
          </thead>
          <tbody>
            {SPREADING_FACTORS.map((sf) => (
              <tr key={sf} className={sf === project.phy.planningSf ? 'text-sky-300' : ''}>
                <td>SF{sf}</td>
                <td className="text-right">{sensitivityDbm(sf, project.phy.bandwidthKHz, 6).toFixed(1)} dBm</td>
                <td className="text-right">{timeOnAir({ sf, bwKHz: project.phy.bandwidthKHz, codingRate: project.phy.codingRate, payloadBytes: project.phy.payloadBytes, preambleSymbols: project.phy.preambleSymbols }).totalMs.toFixed(1)} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-[10px] text-slate-500">Planning SF ToA {toa.totalMs.toFixed(1)} ms ({toa.payloadSymbols} payload symbols).</p>
      </Section>
      <Section title={`Propagation (${project.environment})`}>
        <Row label="Model">
          <Select
            width="w-40"
            value={project.propagation.model}
            options={[
              { value: 'logDistance' as const, label: 'Log-distance (d0 = 1 m)' },
              { value: 'twoRayBreakpoint' as const, label: 'Two-ray breakpoint (outdoor)' },
            ]}
            onChange={(m) => setProp({ model: m })}
          />
        </Row>
        <Row label="n (explicit walls → clean LoS)">
          <NumberField value={project.propagation.exponentClean} min={1.5} max={6} step={0.1} onChange={(v) => setProp({ exponentClean: v })} />
        </Row>
        <Row label="n (bulk, no walls drawn)">
          <NumberField value={project.propagation.exponentBulk} min={1.5} max={6} step={0.1} onChange={(v) => setProp({ exponentBulk: v })} />
        </Row>
        <Row label="Grazing multiplier cap">
          <NumberField value={project.propagation.grazingCap} min={1} max={3} step={0.1} unit="×" onChange={(v) => setProp({ grazingCap: v })} />
        </Row>
        <Row label="Per-obstacle cap (diffraction)">
          <NumberField value={project.propagation.perObstacleCapDb} min={5} max={80} unit="dB" onChange={(v) => setProp({ perObstacleCapDb: v })} />
        </Row>
        <Row label="Total obstacle cap (flanking)">
          <NumberField value={project.propagation.totalObstacleCapDb} min={10} max={150} unit="dB" onChange={(v) => setProp({ totalObstacleCapDb: v })} />
        </Row>
        <Row label="Slab loss / floor">
          <NumberField value={project.propagation.slabLossDb} min={0} max={40} unit="dB" onChange={(v) => setProp({ slabLossDb: v })} />
        </Row>
        <Row label="Storey height">
          <NumberField value={project.propagation.floorHeightM} min={2} max={10} step={0.1} unit="m" onChange={(v) => setProp({ floorHeightM: v })} />
        </Row>
        <Row label="Heatmap cell size">
          <NumberField value={cellM} min={0.25} max={50} step={0.25} unit="m" onChange={setCellM} />
        </Row>
        <Row label="Heatmap reference node height">
          <NumberField value={project.referenceNodeHeightM} min={0} max={50} step={0.1} unit="m" onChange={(v) => update((p) => ({ ...p, referenceNodeHeightM: v }))} />
        </Row>
      </Section>
      <Section title="Wall materials (dB at normal incidence)">
        {project.materials.map((m) => (
          <Row key={m.id} label={`${m.name}${m.thick ? ' · thick' : ''}`}>
            <span className="inline-block h-3 w-3 rounded-sm" style={{ background: m.color }} />
            <NumberField value={m.lossDb} min={0} max={60} step={0.5} unit="dB" onChange={(v) => update((p) => ({ ...p, materials: p.materials.map((x) => (x.id === m.id ? { ...x, lossDb: v } : x)) }))} />
          </Row>
        ))}
      </Section>
      <Section title="Clutter zone types">
        {project.zoneTypes.map((z) => (
          <Row key={z.id} label={z.name}>
            <Select
              width="w-20"
              value={z.mode}
              options={[
                { value: 'perMeter' as const, label: 'dB/m' },
                { value: 'flat' as const, label: 'flat' },
              ]}
              onChange={(mode) => update((p) => ({ ...p, zoneTypes: p.zoneTypes.map((x) => (x.id === z.id ? { ...x, mode } : x)) }))}
            />
            <NumberField value={z.value} min={0} max={60} step={0.1} width="w-14" onChange={(v) => update((p) => ({ ...p, zoneTypes: p.zoneTypes.map((x) => (x.id === z.id ? { ...x, value: v } : x)) }))} />
          </Row>
        ))}
      </Section>
    </div>
  );
}
