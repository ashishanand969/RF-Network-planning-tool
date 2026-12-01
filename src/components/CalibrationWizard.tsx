import { useState } from 'react';
import { useApp } from '../state/store';
import { Btn, NumberField, Row, Select } from './ui';
import { detectDraftWalls } from './imageTools';
import type { SpreadingFactor } from '../lib/types';
import { parseLength } from '../lib/validation';

const STEPS = ['Scale', 'Walls & floors', 'Products & antennas', 'Optimization'];

export default function CalibrationWizard() {
  const app = useApp();
  const { project, update } = app;
  const [step, setStep] = useState(0);
  const [refText, setRefText] = useState('');
  const [bareUnit, setBareUnit] = useState<'m' | 'ft'>('m');
  const [sensitivity, setSensitivity] = useState(0.02);
  const [busy, setBusy] = useState(false);
  const drafts = project.walls.filter((w) => w.draft).length;
  const accepted = project.walls.length - drafts;
  const gws = project.devices.filter((d) => d.role === 'gateway');
  const nodes = project.devices.filter((d) => d.role === 'node');
  const multiFloor = project.devices.some((d) => d.floor !== 0);
  const gwProfiles = app.profiles.filter((p) => p.role !== 'node');
  const nodeProfiles = app.profiles.filter((p) => p.role !== 'gateway');

  const parsed = refText.trim() ? parseLength(refText, bareUnit) : null;
  const refM = parsed && 'meters' in parsed ? parsed.meters : null;

  const close = () => {
    update((p) => ({ ...p, calibrationDone: true }));
    app.setWizardOpen(false);
    app.setTool('select');
  };

  return (
    <div className="absolute left-3 top-3 z-20 max-h-[calc(100%-1.5rem)] w-[min(360px,calc(100%-1.5rem))] overflow-y-auto rounded-lg border border-sky-800 bg-slate-900/95 shadow-2xl backdrop-blur">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <div className="text-sm font-semibold text-slate-100">Layout calibration</div>
        <button type="button" className="text-xs text-slate-400 hover:text-white" onClick={() => app.setWizardOpen(false)}>
          Hide
        </button>
      </div>
      <div className="flex gap-1 px-3 pt-2">
        {STEPS.map((s, i) => (
          <button key={s} type="button" onClick={() => setStep(i)} className={`flex-1 rounded px-1 py-1 text-[10px] ${i === step ? 'bg-sky-700 text-white' : 'bg-slate-800 text-slate-400'}`}>
            {i + 1}. {s}
          </button>
        ))}
      </div>
      <div className="space-y-3 p-3 text-xs text-slate-300">
        {step === 0 && (
          <>
            <p>Draw a reference line along a known dimension (doorway, bay width, column grid), then enter its real length.</p>
            <Btn active={app.tool === 'scale'} onClick={() => app.setTool('scale')}>
              ✎ Draw reference line
            </Btn>
            {app.scaleLinePx ? (
              <div className="space-y-2 rounded bg-slate-800/60 p-2">
                <div className="text-slate-300">Line = {app.scaleLinePx.toFixed(0)} px. Real length:</div>
                <div className="flex items-center gap-1">
                  <input
                    aria-label="Reference length"
                    className={`w-32 rounded border bg-slate-900 px-1.5 py-0.5 text-xs outline-none focus:border-sky-500 ${parsed && 'error' in parsed ? 'border-red-500' : 'border-slate-700'}`}
                    placeholder={bareUnit === 'ft' ? `e.g. 19/4 or 19'4"` : 'e.g. 5.9 or 590 cm'}
                    value={refText}
                    onChange={(e) => setRefText(e.target.value)}
                  />
                  <Select
                    width="w-24"
                    value={bareUnit}
                    options={[
                      { value: 'm' as const, label: 'metres' },
                      { value: 'ft' as const, label: 'feet' },
                    ]}
                    onChange={setBareUnit}
                  />
                </div>
                {parsed && 'error' in parsed && <p className="text-[11px] text-red-400">{parsed.error}</p>}
                {refM !== null && (
                  <p className="text-[11px] text-slate-400">
                    = {refM.toFixed(3)} m ({(refM / 0.3048).toFixed(2)} ft)
                  </p>
                )}
                <p className="text-[10px] text-slate-500">Accepts 5.9 m, 590 cm, 19'4", 19 ft 4 in, or US plan notation 19/4 (feet/inches).</p>
                <Btn
                  variant="primary"
                  disabled={refM === null}
                  onClick={() => {
                    if (refM === null || !app.scaleLinePx) return;
                    const ppm = app.scaleLinePx / refM;
                    update((p) => ({ ...p, pixelsPerMeter: ppm }));
                    app.setTool('select');
                  }}
                >
                  Apply scale{refM !== null ? ` (${(app.scaleLinePx / refM).toFixed(2)} px/m)` : ''}
                </Btn>
              </div>
            ) : null}
            <Row label="…or enter pixels per metre">
              <NumberField value={project.pixelsPerMeter ?? 0} min={0.01} step={0.5} onChange={(v) => v > 0 && update((p) => ({ ...p, pixelsPerMeter: v }))} unit="px/m" />
            </Row>
            {project.pixelsPerMeter && project.image ? (
              <p className="text-emerald-300">
                ✓ Plan = {(project.image.width / project.pixelsPerMeter).toFixed(1)} m × {(project.image.height / project.pixelsPerMeter).toFixed(1)} m ({(project.image.width / project.pixelsPerMeter / 0.3048).toFixed(0)} × {(project.image.height / project.pixelsPerMeter / 0.3048).toFixed(0)} ft)
              </p>
            ) : (
              <p className="text-amber-300">⚠ Scale missing — coverage cannot be computed yet.</p>
            )}
          </>
        )}
        {step === 1 && (
          <>
            <p>
              Auto-detect found <b>{drafts}</b> draft wall(s) (magenta, dashed). {accepted} wall(s) accepted.
            </p>
            <div className="flex flex-wrap gap-1">
              <Btn variant="primary" disabled={!drafts} onClick={() => update((p) => ({ ...p, walls: p.walls.map((w) => ({ ...w, draft: false })) }))}>
                Accept all drafts
              </Btn>
              <Btn variant="danger" disabled={!drafts} onClick={() => update((p) => ({ ...p, walls: p.walls.filter((w) => !w.draft) }))}>
                Clear drafts
              </Btn>
              <Btn
                disabled={!project.image || busy}
                onClick={async () => {
                  if (!project.image) return;
                  setBusy(true);
                  const dw = await detectDraftWalls(project.image, { minRunFrac: sensitivity });
                  update((p) => ({ ...p, walls: [...p.walls.filter((w) => !w.draft), ...dw] }));
                  setBusy(false);
                }}
              >
                {busy ? 'Detecting…' : 'Re-detect'}
              </Btn>
            </div>
            <Row label="Min wall length (fraction of plan)">
              <NumberField value={sensitivity} onChange={setSensitivity} min={0.005} max={0.3} step={0.005} />
            </Row>
            <Row label="Primary wall material (bulk assign)">
              <Select
                value={app.wallMaterial}
                options={project.materials.map((m) => ({ value: m.id, label: `${m.name} (${m.lossDb} dB)` }))}
                onChange={(id) => {
                  app.setWallMaterial(id);
                  update((p) => ({ ...p, walls: p.walls.map((w) => (w.draft ? { ...w, materialId: id } : w)) }));
                }}
              />
            </Row>
            <Btn onClick={() => update((p) => ({ ...p, walls: p.walls.map((w) => ({ ...w, materialId: app.wallMaterial })) }))}>Apply material to ALL walls</Btn>
            <div className="rounded bg-slate-800/60 p-2">
              <div className="mb-1 font-medium">Are gateways and nodes on the same floor?</div>
              <div className="flex gap-1">
                <Btn active={!multiFloor} onClick={() => update((p) => ({ ...p, devices: p.devices.map((d) => ({ ...d, floor: 0 })) }))}>
                  Same floor
                </Btn>
                <Btn active={multiFloor} onClick={() => app.setSelection(null)} title="Set each device's floor in the Inspector">
                  Separated by slabs
                </Btn>
              </div>
              <Row label="Concrete slab loss per floor">
                <NumberField value={project.propagation.slabLossDb} min={0} max={40} step={1} unit="dB" onChange={(v) => update((p) => ({ ...p, propagation: { ...p.propagation, slabLossDb: v } }))} />
              </Row>
              <p className="mt-1 text-[10px] text-slate-500">Typical 12–18 dB per reinforced slab. Set device floors in the Inspector.</p>
            </div>
            <div className="rounded bg-slate-800/60 p-2">
              <div className="mb-1 font-medium">Mark heavy clutter zones</div>
              <div className="flex flex-wrap gap-1">
                {project.zoneTypes.slice(0, 4).map((z) => (
                  <Btn
                    key={z.id}
                    onClick={() => {
                      app.setZoneType(z.id);
                      app.setTool('zoneRect');
                    }}
                  >
                    ▭ {z.name.split(' ')[0]} {z.name.split(' ')[1] ?? ''}
                  </Btn>
                ))}
              </div>
              <p className="mt-1 text-[10px] text-slate-500">Drag a rectangle on the plan (or use the polygon tool P).</p>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <p>Which company/product profiles apply? (Upload vendor antenna files in the Antennas tab.)</p>
            <Row label={`Gateway profile (${gws.length} placed)`}>
              <Select
                width="w-48"
                value={gws[0]?.profileId ?? gwProfiles[0]?.id ?? ''}
                options={gwProfiles.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(id) => update((p) => ({ ...p, devices: p.devices.map((d) => (d.role === 'gateway' ? { ...d, profileId: id } : d)) }))}
              />
            </Row>
            <Row label={`Node profile (${nodes.length} placed)`}>
              <Select
                width="w-48"
                value={project.referenceNodeProfileId}
                options={nodeProfiles.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(id) => update((p) => ({ ...p, referenceNodeProfileId: id, devices: p.devices.map((d) => (d.role === 'node' ? { ...d, profileId: id } : d)) }))}
              />
            </Row>
            <Row label="Gateway mounting height">
              <NumberField value={gws[0]?.heightM ?? 4} min={0} max={200} step={0.5} unit="m" onChange={(v) => update((p) => ({ ...p, devices: p.devices.map((d) => (d.role === 'gateway' ? { ...d, heightM: v } : d)) }))} />
            </Row>
            <Row label="Gateway azimuth (all)">
              <NumberField value={gws[0]?.headingDeg ?? 0} min={0} max={360} step={5} unit="°" onChange={(v) => update((p) => ({ ...p, devices: p.devices.map((d) => (d.role === 'gateway' ? { ...d, headingDeg: v % 360 } : d)) }))} />
            </Row>
            <Row label="Gateway downtilt (all)">
              <NumberField value={gws[0]?.downtiltDeg ?? 0} min={-30} max={60} step={1} unit="°" onChange={(v) => update((p) => ({ ...p, devices: p.devices.map((d) => (d.role === 'gateway' ? { ...d, downtiltDeg: v } : d)) }))} />
            </Row>
            <Row label="Node mounting height">
              <NumberField
                value={project.referenceNodeHeightM}
                min={0}
                max={50}
                step={0.1}
                unit="m"
                onChange={(v) => update((p) => ({ ...p, referenceNodeHeightM: v, devices: p.devices.map((d) => (d.role === 'node' ? { ...d, heightM: v } : d)) }))}
              />
            </Row>
            <div className="flex gap-1">
              <Btn onClick={() => app.setTool('gateway')}>▲ Place gateway</Btn>
              <Btn onClick={() => app.setTool('node')}>● Place node</Btn>
            </div>
            <p className="text-[10px] text-slate-500">Select a device and drag the yellow handle to rotate its antenna; directional lobes are drawn on the plan.</p>
          </>
        )}
        {step === 3 && (
          <>
            <p>What should the plan prioritise?</p>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ['range', 'Max range / penetration', 'SF10–SF12'],
                  ['battery', 'Battery life & airtime', 'SF7–SF9'],
                ] as const
              ).map(([id, t, s]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() =>
                    update((p) => {
                      const sfMin: SpreadingFactor = id === 'range' ? 10 : 7;
                      const sfMax: SpreadingFactor = id === 'range' ? 12 : 9;
                      return {
                        ...p,
                        optimization: id,
                        phy: { ...p.phy, sfMin, sfMax, planningSf: id === 'range' ? 12 : 9 },
                        devices: p.devices.map((d) => (d.role === 'node' ? { ...d, sf: Math.min(sfMax, Math.max(sfMin, d.sf ?? sfMin)) as SpreadingFactor } : d)),
                      };
                    })
                  }
                  className={`rounded border p-2 text-left ${project.optimization === id ? 'border-sky-500 bg-sky-950/50' : 'border-slate-700'}`}
                >
                  <div className="font-medium text-slate-100">{t}</div>
                  <div className="text-[10px] text-slate-400">{s}</div>
                </button>
              ))}
            </div>
            <Row label="Target fade margin (10–15 dB typical)">
              <NumberField value={project.phy.fadeMarginDb} min={0} max={40} step={1} unit="dB" onChange={(v) => update((p) => ({ ...p, phy: { ...p.phy, fadeMarginDb: v } }))} />
            </Row>
            <Row label="Redundancy: gateways per node">
              <NumberField value={project.redundancyTarget} min={1} max={5} integer unit="GW" onChange={(v) => update((p) => ({ ...p, redundancyTarget: v }))} />
            </Row>
            <p className="text-[10px] text-slate-500">Redundancy ≥ 2 means every sensor must be heard by two gateways at the fade margin — use the Optimize tab to auto-place gateways that satisfy it.</p>
            <Btn variant="primary" onClick={close}>
              Finish calibration → compute coverage
            </Btn>
          </>
        )}
      </div>
      <div className="flex justify-between border-t border-slate-800 px-3 py-2">
        <Btn variant="ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>
          ← Back
        </Btn>
        {step < 3 ? (
          <Btn variant="primary" onClick={() => setStep(step + 1)}>
            Next →
          </Btn>
        ) : (
          <span />
        )}
      </div>
    </div>
  );
}
