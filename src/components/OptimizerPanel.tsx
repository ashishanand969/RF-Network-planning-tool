import { useMemo, useState } from 'react';
import { useApp } from '../state/store';
import { Badge, Btn, fmt, NumberField, Row, Section, Select } from './ui';
import { effectiveRange, maxAllowablePathLoss, optimizeGateways, type OptimizerResult } from '../lib/optimizer';
import { buildScene, endpointFromDevice } from '../lib/propagation';
import { profileFor } from '../lib/analysis';
import { defaultGatewayHeight, uid } from '../lib/defaults';
import type { Device } from '../lib/types';

export default function OptimizerPanel() {
  const app = useApp();
  const { project, profiles, update } = app;
  const gwProfiles = profiles.filter((p) => p.role !== 'node');
  const [gwProfileId, setGwProfileId] = useState(project.devices.find((d) => d.role === 'gateway')?.profileId ?? 'nrf-gw8-omni');
  const [height, setHeight] = useState(defaultGatewayHeight(project.environment));
  const [mode, setMode] = useState<'min' | 'fixed'>('min');
  const [count, setCount] = useState(2);
  const [maxGw, setMaxGw] = useState(6);
  const [spacing, setSpacing] = useState(2);
  const [keep, setKeep] = useState(false);
  const [areaWeight, setAreaWeight] = useState(0.3);
  const [minSep, setMinSep] = useState(() => (project.image && project.pixelsPerMeter ? Math.round(Math.max(10, 0.2 * Math.hypot(project.image.width, project.image.height) / project.pixelsPerMeter)) : 15));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<OptimizerResult | null>(null);

  // ---------------- distance budget (how far can a gateway be from a node?)
  const budget = useMemo(() => {
    const gp = profileFor(profiles, gwProfileId);
    const np = profileFor(profiles, project.referenceNodeProfileId);
    if (!gp || !np || !project.pixelsPerMeter) return null;
    const mk = (role: 'gateway' | 'node', pid: string): Device => ({ id: role, name: role, role, pos: { x: 0, y: 0 }, heightM: role === 'gateway' ? height : project.referenceNodeHeightM, floor: 0, headingDeg: 0, downtiltDeg: 0, profileId: pid });
    const gw = endpointFromDevice(mk('gateway', gp.id), gp, project.pixelsPerMeter);
    const nd = endpointFromDevice(mk('node', np.id), np, project.pixelsPerMeter);
    const m = maxAllowablePathLoss(gw, nd, project.phy.planningSf, project.phy.bandwidthKHz, project.phy.fadeMarginDb);
    const mapl = Math.min(m.ulDb, m.dlDb) + gp.pattern.peakGainDbi + np.pattern.peakGainDbi;
    // Ray-marched reach through the real walls/zones from the first gateway (or plan centre)
    const scene = buildScene(project);
    const first = project.devices.find((d) => d.role === 'gateway');
    const origin = first ? first.pos : { x: (project.image?.width ?? 0) / 2, y: (project.image?.height ?? 0) / 2 };
    const gwAt = { ...gw, pos: { x: origin.x / project.pixelsPerMeter, y: origin.y / project.pixelsPerMeter } };
    const eff = project.image ? effectiveRange(scene, gwAt, nd, project, 1) : null;
    return { ...m, mapl, eff, from: first?.name ?? 'plan centre' };
  }, [profiles, gwProfileId, project, height]);

  const run = () => {
    setErr(null);
    setBusy(true);
    setTimeout(() => {
      try {
        const r = optimizeGateways(project, profiles, {
          gatewayProfileId: gwProfileId,
          gatewayHeightM: height,
          redundancy: project.redundancyTarget,
          gatewayCount: mode === 'fixed' ? count : null,
          maxGateways: maxGw,
          candidateSpacingM: spacing,
          keepExisting: keep,
          areaWeight,
          minSeparationM: minSep,
          gatewayFloor: app.activeFloor,
        });
        setRes(r);
        app.setGhostGateways(r.positions);
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setBusy(false);
      }
    }, 20);
  };

  const applyRes = () => {
    if (!res) return;
    update((p) => {
      const kept = keep ? p.devices : p.devices.filter((d) => d.role !== 'gateway');
      const n0 = kept.filter((d) => d.role === 'gateway').length;
      const add: Device[] = res.positions.map((pos, i) => ({ id: uid('gw'), name: `Gateway ${n0 + i + 1}`, role: 'gateway', pos, heightM: height, floor: app.activeFloor, headingDeg: 0, downtiltDeg: 0, profileId: gwProfileId }));
      return { ...p, devices: [...add, ...kept] };
    });
    app.setGhostGateways([]);
    setRes(null);
  };

  return (
    <div>
      <Section title="Gateway ↔ node distance budget">
        {budget ? (
          <div className="num grid grid-cols-2 gap-x-2 text-[11px]">
            <span className="text-slate-400">Max allowable path loss (incl. gains, after {project.phy.fadeMarginDb} dB fade, SF{project.phy.planningSf})</span>
            <span className="text-right">{fmt(budget.mapl)} dB</span>
            <span className="text-slate-400">Limiting direction</span>
            <span className="text-right text-amber-300">{budget.limiting}</span>
            {budget.eff && (
              <>
                <span className="col-span-2 mt-1 text-slate-300">Effective reach from {budget.from} through the drawn walls &amp; zones:</span>
                {budget.eff.edgeFraction === 1 && <span className="col-span-2 text-green-300">Every direction stays above target out to the plan edge — one gateway here covers the whole plan. Add gateways only for redundancy.</span>}
                {budget.eff.edgeFraction < 1 && (
                  <>
                <span className="text-slate-400">Worst direction</span>
                <span className="text-right">{fmt(budget.eff.minM, 0)} m</span>
                <span className="text-slate-400">Median direction</span>
                <span className="text-right">{fmt(budget.eff.medianM, 0)} m</span>
                <span className="text-slate-400">Rays reaching plan edge</span>
                <span className="text-right">{(budget.eff.edgeFraction * 100).toFixed(0)} %</span>
                <span className="text-slate-400">Suggested max GW↔node distance (redundancy {project.redundancyTarget})</span>
                <span className="text-right font-semibold text-sky-300">≈ {fmt(budget.eff.minM, 0)}–{fmt(budget.eff.medianM, 0)} m</span>
                  </>
                )}
              </>
            )}
          </div>
        ) : (
          <p className="text-[11px] text-slate-500">Calibrate scale and pick profiles to see the distance budget.</p>
        )}
        <p className="text-[10px] text-slate-500">Reach is marched in 1 m steps along 72 bearings with the full ray-wall engine. With redundancy ≥ 2 every node should sit inside the worst-direction reach of two gateways — the optimizer below enforces that exactly.</p>
      </Section>
      <Section title="Auto-place gateways (redundancy-aware)">
        <Row label="Gateway profile">
          <Select width="w-44" value={gwProfileId} options={gwProfiles.map((p) => ({ value: p.id, label: p.name }))} onChange={setGwProfileId} />
        </Row>
        <Row label="Mounting height">
          <NumberField value={height} min={0.5} max={200} step={0.5} unit="m" onChange={setHeight} />
        </Row>
        <Row label="Redundancy (GWs per node)">
          <NumberField value={project.redundancyTarget} min={1} max={5} integer unit="GW" onChange={(v) => update((p) => ({ ...p, redundancyTarget: v }))} />
        </Row>
        <Row label="Gateway count">
          <Select
            width="w-36"
            value={mode}
            options={[
              { value: 'min' as const, label: 'Find minimum' },
              { value: 'fixed' as const, label: 'Fixed number' },
            ]}
            onChange={setMode}
          />
        </Row>
        {mode === 'fixed' ? (
          <Row label="Number of gateways">
            <NumberField value={count} min={1} max={20} integer onChange={setCount} />
          </Row>
        ) : (
          <Row label="Max gateways to try">
            <NumberField value={maxGw} min={1} max={20} integer onChange={setMaxGw} />
          </Row>
        )}
        <Row label="Candidate grid spacing">
          <NumberField value={spacing} min={0.5} max={100} step={0.5} unit="m" onChange={setSpacing} />
        </Row>
        <Row label="Min spacing between gateways">
          <NumberField value={minSep} min={0} max={10000} step={1} unit="m" onChange={setMinSep} />
        </Row>
        <Row label="Area-coverage weight (0–1)">
          <NumberField value={areaWeight} min={0} max={1} step={0.1} onChange={setAreaWeight} />
        </Row>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep existing gateways, only add new ones
        </label>
        <Btn variant="primary" disabled={busy} onClick={run}>
          {busy ? 'Optimizing…' : '▶ Run optimizer'}
        </Btn>
        {err && <p className="text-[11px] text-red-300">⚠ {err}</p>}
      </Section>
      {res && (
        <Section title="Proposal (purple rings on plan)">
          <div className="flex flex-wrap gap-1">
            <Badge tone={res.nodesMeetingRedundancy === res.totalNodes ? 'ok' : 'warn'}>
              {res.nodesMeetingRedundancy}/{res.totalNodes} nodes ≥ {project.redundancyTarget} GW
            </Badge>
            <Badge tone="info">{res.positions.length} new GW</Badge>
            <Badge tone="info">area {(res.areaCoverage * 100).toFixed(0)} %</Badge>
          </div>
          <table className="num w-full text-[11px]">
            <tbody>
              {res.perNodeCount.map((n) => (
                <tr key={n.nodeId}>
                  <td className="truncate pr-1 text-slate-300">{n.name}</td>
                  <td className={`text-right ${n.count < project.redundancyTarget ? 'text-amber-300' : 'text-green-300'}`}>{n.count} GW</td>
                  <td className="text-right text-slate-400">{fmt(n.bestMarginDb)} dB</td>
                </tr>
              ))}
            </tbody>
          </table>
          {res.info.map((n) => (
            <p key={n} className="text-[11px] text-slate-400">
              ℹ {n}
            </p>
          ))}
          {res.notes.map((n) => (
            <p key={n} className="text-[11px] text-amber-300">
              ⚠ {n}
            </p>
          ))}
          <p className="text-[10px] text-slate-500">
            {res.candidatesEvaluated} candidate sites · {res.iterations} refinement passes · {res.ms.toFixed(0)} ms
          </p>
          <div className="flex gap-1">
            <Btn variant="primary" onClick={applyRes}>
              Apply {keep ? '(add)' : '(replace gateways)'}
            </Btn>
            <Btn
              variant="ghost"
              onClick={() => {
                setRes(null);
                app.setGhostGateways([]);
              }}
            >
              Discard
            </Btn>
          </div>
        </Section>
      )}
    </div>
  );
}
