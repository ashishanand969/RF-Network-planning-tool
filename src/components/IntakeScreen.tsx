import { useState } from 'react';
import { useApp } from '../state/store';
import type { EnvironmentKind } from '../lib/types';
import { newProject } from '../lib/defaults';
import { sampleWarehouse } from '../lib/sample';
import { detectDraftWalls, planImageFromFile } from './imageTools';

const ENV: Array<{ id: EnvironmentKind; title: string; desc: string[] }> = [
  {
    id: 'indoor',
    title: 'Indoor',
    desc: ['Floor plan / facility layout', 'COST-231 multi-wall + log-distance (n ≈ 2.1 clean LoS)', 'Floor-slab penetration, gateway ≈ 4 m', 'Racking, cold rooms, machinery zones'],
  },
  {
    id: 'outdoor',
    title: 'Outdoor',
    desc: ['Site map / campus layout', 'Two-ray breakpoint LoS model + building obstacles', 'Foliage dB/m zones, gateway ≈ 15 m mast', 'Wider coverage contours'],
  },
  {
    id: 'hybrid',
    title: 'Hybrid',
    desc: ['Buildings + yard on one plan', 'Indoor wall engine with outdoor zones', 'Gateway ≈ 8 m (roof edge / wall)', 'Foliage & building obstacle zones'],
  },
];

export default function IntakeScreen() {
  const app = useApp();
  const [env, setEnv] = useState<EnvironmentKind>('indoor');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = async (file: File | null) => {
    setErr(null);
    setBusy(true);
    try {
      const p = newProject(env, file ? file.name.replace(/\.\w+$/, '') : 'Blank site');
      if (file) {
        p.image = await planImageFromFile(file);
        try {
          p.walls = await detectDraftWalls(p.image);
        } catch (e) {
          console.warn('Wall detection failed', e);
        }
      } else {
        p.image = { src: blankSvg(), width: 1600, height: 1000, fileName: 'blank.svg' };
      }
      app.replace(p);
      app.setStarted(true);
      app.setWizardOpen(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center overflow-auto bg-gradient-to-b from-slate-950 to-slate-900 p-6">
      <div className="w-full max-w-4xl">
        <h1 className="text-2xl font-semibold text-slate-100">LoRa / LoRaWAN RF Network Planner</h1>
        <p className="mt-1 text-sm text-slate-400">IN865 (WPC) default · EU868 · US915 · AS923 — multi-wall ray engine, antenna pattern files, uplink/downlink budgets, redundancy-aware gateway placement.</p>

        <h2 className="mt-6 text-sm font-semibold text-slate-200">1 · Is this deployment indoor or outdoor?</h2>
        <div className="mt-2 grid gap-3 md:grid-cols-3">
          {ENV.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => setEnv(e.id)}
              className={`rounded-lg border p-4 text-left transition ${env === e.id ? 'border-sky-500 bg-sky-950/40' : 'border-slate-700 bg-slate-900 hover:border-slate-500'}`}
            >
              <div className="text-base font-semibold text-slate-100">{e.title}</div>
              <ul className="mt-2 space-y-1 text-xs text-slate-400">
                {e.desc.map((d) => (
                  <li key={d}>• {d}</li>
                ))}
              </ul>
            </button>
          ))}
        </div>

        <h2 className="mt-6 text-sm font-semibold text-slate-200">2 · Load a layout</h2>
        <div className="mt-2 grid gap-3 md:grid-cols-3">
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-600 bg-slate-900 p-5 text-center hover:border-sky-500">
            <span className="text-sm font-medium text-slate-100">Upload floor plan / site map</span>
            <span className="mt-1 text-xs text-slate-400">PNG, JPG or SVG — draft walls are auto-detected</span>
            <input type="file" accept=".png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml" className="hidden" disabled={busy} onChange={(e) => e.target.files?.[0] && start(e.target.files[0])} />
          </label>
          <button
            type="button"
            className="rounded-lg border border-emerald-700 bg-emerald-950/40 p-5 text-left hover:border-emerald-500"
            onClick={() => {
              app.replace(sampleWarehouse());
              app.setStarted(true);
              app.setWizardOpen(false);
            }}
          >
            <div className="text-sm font-medium text-emerald-200">Load sample warehouse (indoor)</div>
            <div className="mt-1 text-xs text-slate-400">60 × 40 m · office, cold room, 4 racking bays, docks · sample vendor antenna files · 10 sensors</div>
          </button>
          <button type="button" disabled={busy} onClick={() => start(null)} className="rounded-lg border border-slate-700 bg-slate-900 p-5 text-left hover:border-slate-500">
            <div className="text-sm font-medium text-slate-100">Blank canvas</div>
            <div className="mt-1 text-xs text-slate-400">Trace walls manually on an empty grid</div>
          </button>
        </div>
        {busy && <p className="mt-3 text-xs text-sky-300">Loading layout and detecting walls…</p>}
        {err && <p className="mt-3 rounded bg-red-950/60 px-3 py-2 text-xs text-red-300">{err}</p>}
        <p className="mt-6 text-[11px] text-slate-500">Everything runs locally in your browser — nothing is uploaded. Sample antenna data is for a fictional vendor ("Nimbus RF Labs") and is illustrative only.</p>
      </div>
    </div>
  );
}

function blankSvg(): string {
  const lines: string[] = [];
  for (let x = 0; x <= 1600; x += 40) lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="1000" stroke="#e5e7eb" stroke-width="1"/>`);
  for (let y = 0; y <= 1000; y += 40) lines.push(`<line x1="0" y1="${y}" x2="1600" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#fafafa"/>${lines.join('')}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
