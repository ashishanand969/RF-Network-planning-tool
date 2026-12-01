import { useMemo, useState } from 'react';
import { useApp } from '../state/store';
import { Btn, fmt, Section } from './ui';
import { evaluateProject, profileFor } from '../lib/analysis';
import { computeHeatmap, coverageFraction } from '../lib/heatmap';
import { endpointFromDevice } from '../lib/propagation';
import { buildReport, download, nodesCsv } from '../lib/report';
import { sampleWarehouse, sampleWarehouseTwoSectors } from '../lib/sample';
import { uid } from '../lib/defaults';
import type { DeviceProfile, Project } from '../lib/types';
import { embedPlanInHtml, encodePlan, isProject, isSingleFileHtml, shareUrl } from '../lib/share';

interface Metrics {
  gateways: number;
  nodesOk: number;
  nodes: number;
  minMargin: number;
  avgMargin: number;
  redundancyMet: number;
  coverage: number;
  violations: number;
}

function metricsFor(p: Project, profiles: DeviceProfile[]): Metrics | null {
  if (!p.pixelsPerMeter || !p.image) return null;
  const ev = evaluateProject(p, profiles);
  const margins = ev.nodes.map((n) => (n.link ? Math.min(n.link.uplink.marginDb, n.link.downlink.marginDb) : -100));
  let coverage = 0;
  const ref = profileFor(profiles, p.referenceNodeProfileId);
  if (ref && ev.gatewayEps.length) {
    const refEp = endpointFromDevice({ id: 'r', name: 'r', role: 'node', pos: { x: 0, y: 0 }, heightM: p.referenceNodeHeightM, floor: 0, headingDeg: 0, downtiltDeg: 0, profileId: ref.id }, ref, p.pixelsPerMeter);
    const g = computeHeatmap(ev.scene, ev.gatewayEps.map((x) => x.ep), refEp, p.phy, { widthM: p.image.width / p.pixelsPerMeter, heightM: p.image.height / p.pixelsPerMeter, cellM: 2, maxAxisCells: 60 });
    coverage = coverageFraction(g, p.phy.fadeMarginDb);
  }
  return {
    gateways: ev.gatewayEps.length,
    nodesOk: ev.nodes.filter((n) => n.status === 'ok').length,
    nodes: ev.nodes.length,
    minMargin: margins.length ? Math.min(...margins) : NaN,
    avgMargin: margins.length ? margins.reduce((a, b) => a + b, 0) / margins.length : NaN,
    redundancyMet: ev.nodes.filter((n) => n.redundancy >= p.redundancyTarget).length,
    coverage,
    violations: ev.compliance.filter((c) => !c.result.compliant).length,
  };
}

export default function ScenarioPanel() {
  const app = useApp();
  const { project, profiles, scenarios, setScenarios, evaluation } = app;
  const [name, setName] = useState('');
  const current = useMemo(() => metricsFor(project, profiles), [project, profiles]);
  const rows = useMemo(() => scenarios.map((s) => ({ s, m: metricsFor(s.project, profiles) })), [scenarios, profiles]);

  const save = () => {
    const n = name.trim() || `${project.name} — ${new Date().toLocaleTimeString()}`;
    setScenarios([...scenarios, { id: uid('sc'), name: n, savedAt: new Date().toISOString(), project: structuredClone(project) }]);
    setName('');
  };

  const exportPng = () => {
    const c = app.canvasRef.current;
    if (!c) return;
    c.toBlob((b) => b && download(`${slug(project.name)}-coverage.png`, b, 'image/png'));
  };

  return (
    <div>
      <Section title="Save & compare scenarios">
        <div className="flex gap-1">
          <input className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs" placeholder="Scenario name, e.g. 1 central omni" value={name} onChange={(e) => setName(e.target.value)} />
          <Btn variant="primary" onClick={save} disabled={!project.image}>
            Save
          </Btn>
        </div>
        <div className="flex flex-wrap gap-1">
          <Btn
            onClick={() => {
              const a = sampleWarehouse();
              const b = sampleWarehouseTwoSectors();
              setScenarios([...scenarios, { id: uid('sc'), name: '1 central omni (sample)', savedAt: new Date().toISOString(), project: a }, { id: uid('sc'), name: '2 edge sector patches (sample)', savedAt: new Date().toISOString(), project: b }]);
            }}
          >
            + Add sample comparison pair
          </Btn>
        </div>
        <div className="overflow-x-auto">
          <table className="num w-full text-[10px]">
            <thead className="text-slate-500">
              <tr>
                <th className="text-left font-normal">Scenario</th>
                <th className="font-normal">GW</th>
                <th className="font-normal">OK</th>
                <th className="font-normal">Redund.</th>
                <th className="font-normal">Min dB</th>
                <th className="font-normal">Avg dB</th>
                <th className="font-normal">Area</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {current && <MetricRow name="▶ Current" m={current} highlight />}
              {rows.map(({ s, m }) =>
                m ? (
                  <MetricRow
                    key={s.id}
                    name={s.name}
                    m={m}
                    actions={
                      <>
                        <button type="button" className="text-sky-400 hover:underline" onClick={() => app.replace(structuredClone(s.project))}>
                          load
                        </button>{' '}
                        <button type="button" className="text-red-400" onClick={() => setScenarios(scenarios.filter((x) => x.id !== s.id))}>
                          ✕
                        </button>
                      </>
                    }
                  />
                ) : null,
              )}
            </tbody>
          </table>
        </div>
        <p className="text-[10px] text-slate-500">Area = fraction of plan cells meeting the fade margin (2 m grid). Scenarios persist in this browser.</p>
      </Section>
      <ShareSection />
      <Section title="Export">
        <div className="flex flex-wrap gap-1">
          <Btn disabled={!evaluation} onClick={() => evaluation && download(`${slug(project.name)}-report.json`, JSON.stringify(buildReport(project, profiles, evaluation, current?.coverage ?? null), null, 2), 'application/json')}>
            Engineering report (JSON)
          </Btn>
          <Btn disabled={!evaluation} onClick={() => evaluation && download(`${slug(project.name)}-nodes.csv`, nodesCsv(evaluation), 'text/csv')}>
            Node table (CSV)
          </Btn>
          <Btn disabled={!project.image} onClick={exportPng}>
            Annotated plan (PNG)
          </Btn>
          <Btn onClick={() => download(`${slug(project.name)}.loraplan.json`, JSON.stringify(project), 'application/json')}>Save project file</Btn>
          <label className="cursor-pointer rounded bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700">
            Open project file
            <input
              type="file"
              accept=".json"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  const p = JSON.parse(await f.text()) as unknown;
                  if (!isProject(p)) throw new Error('Not a planner project file.');
                  app.replace(p);
                } catch (err) {
                  alert(`Could not open project: ${(err as Error).message}`);
                }
              }}
            />
          </label>
        </div>
      </Section>
    </div>
  );
}

function MetricRow({ name, m, highlight, actions }: { name: string; m: Metrics; highlight?: boolean; actions?: React.ReactNode }) {
  return (
    <tr className={highlight ? 'text-sky-200' : 'text-slate-300'}>
      <td className="max-w-[110px] truncate" title={name}>
        {name}
      </td>
      <td className="text-center">{m.gateways}</td>
      <td className={`text-center ${m.nodesOk < m.nodes ? 'text-amber-300' : 'text-green-300'}`}>
        {m.nodesOk}/{m.nodes}
      </td>
      <td className="text-center">
        {m.redundancyMet}/{m.nodes}
      </td>
      <td className="text-center">{fmt(m.minMargin)}</td>
      <td className="text-center">{fmt(m.avgMargin)}</td>
      <td className="text-center">{(m.coverage * 100).toFixed(0)}%</td>
      <td className="whitespace-nowrap text-right">{actions}</td>
    </tr>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'lora-plan';

function ShareSection() {
  const { project } = useApp();
  const [link, setLink] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);

  const makeLink = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const enc = await encodePlan(project);
      const url = shareUrl(window.location.href, enc);
      setLink(url);
      if (url.length > 2_000_000) {
        setMsg(`Link is ${kb(url.length)} — too long for most browsers. Use the standalone file instead (or a smaller plan image).`);
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        setMsg(`Link copied (${kb(url.length)}). The plan travels inside the link — nothing is uploaded.`);
      } catch {
        setMsg(`Link ready (${kb(url.length)}) — copy it from the box below.`);
      }
    } catch (e) {
      setMsg(`Could not create link: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const downloadStandalone = async () => {
    setBusy(true);
    setMsg(null);
    try {
      let html: string;
      try {
        const res = await fetch(window.location.href.split('#')[0], { cache: 'no-store' });
        html = await res.text();
      } catch {
        // file:// pages cannot fetch themselves — serialise a clean copy of the live document.
        const doc = document.documentElement.cloneNode(true) as HTMLElement;
        const root = doc.querySelector('#root');
        if (root) root.innerHTML = '';
        html = `<!doctype html>\n${doc.outerHTML}`;
      }
      if (!isSingleFileHtml(html)) {
        setMsg('Standalone export needs the single-file build of the planner (npm run build:single). This copy loads its code from separate files.');
        return;
      }
      const out = embedPlanInHtml(html, project);
      download(`${slug(project.name)}.html`, out, 'text/html');
      setMsg(`Downloaded ${kb(out.length)} self-contained file — teammates can open it offline in any browser.`);
    } catch (e) {
      setMsg(`Could not build standalone file: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Share with your team">
      <p className="text-[11px] text-slate-400">No server involved: the plan is compressed into the link itself, or embedded in a single HTML file.</p>
      <div className="flex flex-wrap gap-1">
        <Btn variant="primary" disabled={busy || !project.image} onClick={makeLink}>
          Copy share link
        </Btn>
        <Btn disabled={busy || !project.image} onClick={downloadStandalone}>
          Download standalone file (.html)
        </Btn>
      </div>
      {msg && <p className="text-[11px] text-sky-300">{msg}</p>}
      {link && link.length <= 2_000_000 && <textarea readOnly className="h-16 w-full rounded border border-slate-700 bg-slate-950 p-1 font-mono text-[10px] text-slate-400" value={link} onFocus={(e) => e.currentTarget.select()} />}
      <p className="text-[10px] text-slate-500">Anyone with the link or file can see the plan (including the floor-plan image), so share it only with people who should see the layout.</p>
    </Section>
  );
}
