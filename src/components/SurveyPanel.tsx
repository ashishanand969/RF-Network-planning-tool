import { useMemo, useState } from 'react';
import { useApp } from '../state/store';
import { Badge, Btn, fmt, Section } from './ui';
import { applyFit, fitCalibration, parseSurveyCsv, residuals, stats, surveyToCsv, syntheticSurvey, type FitResult } from '../lib/measurements';
import { download } from '../lib/report';

export default function SurveyPanel() {
  const { project, profiles, update, showResiduals, setShowResiduals, evaluation } = useApp();
  const points = project.measurements ?? [];
  const [err, setErr] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [fit, setFit] = useState<FitResult | null>(null);
  const [fitOffset, setFitOffset] = useState(true);

  const current = useMemo(() => {
    if (!points.length || !evaluation?.gatewayEps.length) return null;
    try {
      const r = residuals(project, profiles, points);
      return { r, s: stats(r) };
    } catch {
      return null;
    }
  }, [project, profiles, points, evaluation]);

  const matName = (id: string) => project.materials.find((m) => m.id === id)?.name ?? id;
  const matLoss = (id: string) => project.materials.find((m) => m.id === id)?.lossDb ?? 0;
  const zoneName = (id: string) => project.zoneTypes.find((z) => z.id === id)?.name ?? id;
  const zoneVal = (id: string) => project.zoneTypes.find((z) => z.id === id);

  return (
    <div>
      <Section title="Survey readings">
        <p className="text-[11px] text-slate-400">
          Import walk-test / drive-test RSSI readings to calibrate the model to the real building. CSV columns: <code className="text-slate-300">x,y,rssi</code> (metres from the plan’s top-left) plus optional <code className="text-slate-300">floor, gateway, direction (ul|dl), snr, label</code>. Use <code className="text-slate-300">x_px,y_px</code> for plan pixels.
        </p>
        <label className="block cursor-pointer rounded border border-dashed border-slate-600 px-2 py-2 text-center text-xs text-slate-300 hover:border-sky-500">
          Import survey CSV
          <input
            type="file"
            accept=".csv,.txt"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setErr(null);
              setFit(null);
              try {
                const r = parseSurveyCsv(await f.text(), project);
                setWarnings(r.warnings);
                update((p) => ({ ...p, measurements: [...(p.measurements ?? []), ...r.points] }));
              } catch (er) {
                setErr((er as Error).message);
              }
            }}
          />
        </label>
        <div className="flex flex-wrap gap-1">
          <Btn
            title="Creates fake readings from a lossier 'true' building — for trying the calibration workflow only"
            disabled={!project.pixelsPerMeter || !evaluation?.gatewayEps.length}
            onClick={() => {
              setErr(null);
              setFit(null);
              try {
                const pts = syntheticSurvey(project, profiles, { exponent: (evaluation?.scene.n ?? 2.1) + 0.25, offsetDb: 2, materialScale: { concrete: 1.3, brick: 1.4, drywall: 1.5 }, zoneScale: { racking: 1.6 } }, 60, 1.5, Date.now() % 1000);
                update((p) => ({ ...p, measurements: [...(p.measurements ?? []), ...pts.map((m) => ({ ...m, label: `SYN-${m.label}` }))] }));
              } catch (er) {
                setErr((er as Error).message);
              }
            }}
          >
            + Synthetic demo survey
          </Btn>
          <Btn disabled={!points.length} onClick={() => download(`${project.name}-survey.csv`, surveyToCsv(points, project), 'text/csv')}>
            Export CSV
          </Btn>
          <Btn
            variant="danger"
            disabled={!points.length}
            onClick={() => {
              update((p) => ({ ...p, measurements: [] }));
              setFit(null);
            }}
          >
            Clear
          </Btn>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={showResiduals} onChange={(e) => setShowResiduals(e.target.checked)} /> Show measured − predicted (dB) on the plan
        </label>
        {err && <p className="text-[11px] text-red-300">⚠ {err}</p>}
        {warnings.slice(0, 6).map((w) => (
          <p key={w} className="text-[11px] text-amber-300">
            ⚠ {w}
          </p>
        ))}
        {warnings.length > 6 && <p className="text-[11px] text-amber-300">…and {warnings.length - 6} more rows skipped.</p>}
        {points.some((p) => p.label?.startsWith('SYN-')) && <p className="text-[11px] text-amber-300">Contains synthetic demo readings — not real measurements.</p>}
      </Section>

      {current && (
        <Section title={`Model vs. ${points.length} readings`} right={<Badge tone={current.s.rmseDb < 4 ? 'ok' : current.s.rmseDb < 8 ? 'warn' : 'bad'}>RMSE {fmt(current.s.rmseDb)} dB</Badge>}>
          <div className="num grid grid-cols-2 gap-x-2 text-[11px]">
            <span className="text-slate-400">Mean error (bias)</span>
            <span className="text-right">{fmt(current.s.meanDb)} dB</span>
            <span className="text-slate-400">Std. deviation</span>
            <span className="text-right">{fmt(current.s.stdDb)} dB</span>
            <span className="text-slate-400">Worst reading</span>
            <span className="text-right">{fmt(current.s.maxAbsDb)} dB</span>
          </div>
          <p className="text-[10px] text-slate-500">Positive error = the building is better than modelled; negative = lossier. 4–8 dB RMSE is typical for an uncalibrated indoor model.</p>
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={fitOffset} onChange={(e) => setFitOffset(e.target.checked)} /> Also fit a global system-loss offset
          </label>
          <Btn
            variant="primary"
            disabled={points.length < 3}
            onClick={() => {
              setErr(null);
              try {
                setFit(fitCalibration(project, profiles, points, { fitOffset }));
              } catch (er) {
                setErr((er as Error).message);
              }
            }}
          >
            Fit model to readings
          </Btn>
        </Section>
      )}

      {fit && (
        <Section title="Calibration result">
          <div className="flex gap-1">
            <Badge tone="warn">before {fmt(fit.before.rmseDb)} dB RMSE</Badge>
            <Badge tone="ok">after {fmt(fit.after.rmseDb)} dB RMSE</Badge>
          </div>
          <table className="num w-full text-[11px]">
            <thead className="text-slate-500">
              <tr>
                <th className="text-left font-normal">Parameter</th>
                <th className="text-right font-normal">Now</th>
                <th className="text-right font-normal">Fitted</th>
                <th className="text-right font-normal">Readings</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Path-loss exponent n</td>
                <td className="text-right">{fmt(evaluation?.scene.n, 2)}</td>
                <td className="text-right">{fmt(fit.params.exponent, 2)}</td>
                <td className="text-right">{fit.before.n}</td>
              </tr>
              <tr>
                <td>System offset</td>
                <td className="text-right">{fmt(project.propagation.calibrationOffsetDb ?? 0)} dB</td>
                <td className="text-right">{fmt(fit.params.offsetDb)} dB</td>
                <td className="text-right">{fit.before.n}</td>
              </tr>
              {Object.entries(fit.params.materialScale).map(([id, k]) => (
                <tr key={id}>
                  <td>{matName(id)}</td>
                  <td className="text-right">{fmt(matLoss(id))} dB</td>
                  <td className="text-right">
                    {fmt(matLoss(id) * k)} dB <span className="text-slate-500">×{fmt(k, 2)}</span>
                  </td>
                  <td className="text-right">{fit.support[`m:${id}`]}</td>
                </tr>
              ))}
              {Object.entries(fit.params.zoneScale).map(([id, k]) => {
                const z = zoneVal(id);
                const unit = z?.mode === 'flat' ? 'dB' : 'dB/m';
                return (
                  <tr key={id}>
                    <td>{zoneName(id)}</td>
                    <td className="text-right">
                      {fmt(z?.value, 2)} {unit}
                    </td>
                    <td className="text-right">
                      {fmt((z?.value ?? 0) * k, 2)} {unit}
                    </td>
                    <td className="text-right">{fit.support[`z:${id}`]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {fit.notes.map((n) => (
            <p key={n} className="text-[11px] text-amber-300">
              ⚠ {n}
            </p>
          ))}
          <div className="flex gap-1">
            <Btn
              variant="primary"
              onClick={() => {
                update((p) => applyFit(p, fit.params));
                setFit(null);
              }}
            >
              Apply to model
            </Btn>
            <Btn variant="ghost" onClick={() => setFit(null)}>
              Discard
            </Btn>
          </div>
          <p className="text-[10px] text-slate-500">Applying updates the path-loss exponent, wall-material and zone losses, and the system offset. Undo with ⌘Z.</p>
          <div className="text-[11px] text-slate-400">Largest remaining errors:</div>
          {[...fit.residualsAfter]
            .sort((a, b) => Math.abs(b.error) - Math.abs(a.error))
            .slice(0, 6)
            .map((r) => (
              <div key={r.id} className="num flex justify-between text-[11px]">
                <span className="truncate">{r.label ?? r.id}</span>
                <span>
                  {fmt(r.measured)} vs {fmt(r.predicted)} dBm ({r.error >= 0 ? '+' : ''}
                  {fmt(r.error)})
                </span>
              </div>
            ))}
        </Section>
      )}
    </div>
  );
}
