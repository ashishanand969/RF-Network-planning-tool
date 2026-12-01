import { useEffect, useState } from 'react';
import { AppProvider, useApp, type Tool } from './state/store';
import IntakeScreen from './components/IntakeScreen';
import PlanCanvas from './components/PlanCanvas';
import CalibrationWizard from './components/CalibrationWizard';
import Inspector from './components/Inspector';
import DiagnosticsPanel from './components/DiagnosticsPanel';
import AntennaLibrary from './components/AntennaLibrary';
import SettingsPanel from './components/SettingsPanel';
import OptimizerPanel from './components/OptimizerPanel';
import ScenarioPanel from './components/ScenarioPanel';
import { Badge, Btn, Select } from './components/ui';
import ErrorBoundary from './components/ErrorBoundary';
import FloorsPanel, { allFloors, floorName } from './components/FloorsPanel';
import SurveyPanel from './components/SurveyPanel';
import { decodePlan, embeddedPlan, planFromHash } from './lib/share';
import { REGIONS, getCategory } from './lib/regulatory';
import type { HeatmapLayer } from './lib/types';

export default function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}

const TOOLS: Array<{ id: Tool; label: string; key: string; title: string }> = [
  { id: 'select', label: '↖', key: 'V', title: 'Select / move / rotate (drag yellow handle)' },
  { id: 'pan', label: '✋', key: 'H', title: 'Pan' },
  { id: 'wall', label: '╱', key: 'W', title: 'Trace walls (45° snap, Shift = free, vertex snap)' },
  { id: 'zoneRect', label: '▭', key: 'Z', title: 'Rectangle clutter zone' },
  { id: 'zonePoly', label: '⬠', key: 'P', title: 'Polygon clutter zone' },
  { id: 'gateway', label: '▲', key: 'G', title: 'Place gateway' },
  { id: 'node', label: '●', key: 'N', title: 'Place sensor node' },
  { id: 'scale', label: '📏', key: 'S', title: 'Scale reference line' },
];

const LAYERS: Array<{ value: HeatmapLayer; label: string }> = [
  { value: 'margin', label: 'Link margin' },
  { value: 'ulRssi', label: 'Uplink RSSI' },
  { value: 'dlRssi', label: 'Downlink RSSI' },
  { value: 'sf', label: 'Achievable SF' },
  { value: 'redundancy', label: 'Redundancy (# GW)' },
  { value: 'none', label: 'Off' },
];

type Tab = 'inspect' | 'diagnostics' | 'optimize' | 'survey' | 'floors' | 'antennas' | 'settings' | 'scenarios';

function Shell() {
  const app = useApp();
  const { project } = app;
  const [tab, setTab] = useState<Tab>('diagnostics');
  const [panelOpen, setPanelOpen] = useState(false);
  useSharedPlanLoader();
  if (!app.started) return <IntakeScreen />;
  const floors = allFloors(project);
  const cat = getCategory(project.regulatory.region, project.regulatory.categoryId);
  const bad = app.evaluation?.compliance.some((c) => !c.result.compliant);

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-800 bg-slate-900 px-3 py-2">
        <div className="hidden whitespace-nowrap text-sm font-semibold text-sky-300 md:block">LoRa RF Planner</div>
        <input className="w-40 min-w-0 rounded md:w-64 border border-transparent bg-transparent px-1 text-sm text-slate-200 hover:border-slate-700 focus:border-sky-600 focus:outline-none" value={project.name} onChange={(e) => app.update((p) => ({ ...p, name: e.target.value }), false)} />
        <Badge tone="info">{project.environment.toUpperCase()}</Badge>
        <Badge tone={bad ? 'bad' : 'ok'}>
          {REGIONS[project.regulatory.region].id} · {cat.limitDbm} dBm {cat.limitType}
          {bad ? ' · VIOLATION' : ''}
        </Badge>
        {!project.pixelsPerMeter && <Badge tone="warn">SCALE NOT SET</Badge>}
        <div className="flex items-center gap-0.5 rounded bg-slate-800/60 p-0.5" title="Viewed / edited floor">
          {floors.map((f) => (
            <button
              key={f}
              type="button"
              title={floorName(project, f)}
              onClick={() => app.setActiveFloor(f)}
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${app.activeFloor === f ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-700'}`}
            >
              F{f}
            </button>
          ))}
          <button
            type="button"
            title="Manage floors"
            onClick={() => {
              setTab('floors');
              setPanelOpen(true);
            }}
            className="rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-700"
          >
            ＋
          </button>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Btn variant="ghost" disabled={!app.canUndo} onClick={app.undo} title="Undo (⌘Z)">
            ↶
          </Btn>
          <Btn variant="ghost" disabled={!app.canRedo} onClick={app.redo} title="Redo (⇧⌘Z)">
            ↷
          </Btn>
          <Btn onClick={() => app.setWizardOpen(!app.wizardOpen)}>Calibration</Btn>
          <Btn className="lg:hidden" active={panelOpen} onClick={() => setPanelOpen(!panelOpen)}>
            Panels
          </Btn>
          <Btn variant="ghost" onClick={() => app.setStarted(false)}>
            New…
          </Btn>
        </div>
      </header>
      {app.notice && (
        <div className="flex items-center justify-between bg-sky-900/70 px-3 py-1 text-xs text-sky-100">
          <span>{app.notice}</span>
          <button type="button" className="text-sky-200 hover:text-white" onClick={() => app.setNotice(null)}>
            ✕
          </button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        <aside className="flex w-12 flex-col items-center gap-1 border-r border-slate-800 bg-slate-900 py-2">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              title={`${t.title} (${t.key})`}
              onClick={() => app.setTool(t.id)}
              className={`flex h-9 w-9 flex-col items-center justify-center rounded text-sm ${app.tool === t.id ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-800'}`}
            >
              {t.label}
              <span className="text-[8px] leading-none opacity-60">{t.key}</span>
            </button>
          ))}
        </aside>
        <main className="relative min-w-0 flex-1">
          <div className="absolute right-3 top-3 z-10 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center justify-end gap-2" style={{ marginTop: app.layer !== 'none' ? 120 : 0 }}>
            {(app.tool === 'wall' || app.tool === 'select') && (
              <span className="flex items-center gap-1 rounded bg-slate-900/90 px-2 py-1 text-[11px] text-slate-300">
                Wall material
                <Select width="w-36" value={app.wallMaterial} options={project.materials.map((m) => ({ value: m.id, label: `${m.name} ${m.lossDb} dB` }))} onChange={app.setWallMaterial} />
              </span>
            )}
            {(app.tool === 'zoneRect' || app.tool === 'zonePoly') && (
              <span className="flex items-center gap-1 rounded bg-slate-900/90 px-2 py-1 text-[11px] text-slate-300">
                Zone type
                <Select width="w-40" value={app.zoneType} options={project.zoneTypes.map((z) => ({ value: z.id, label: `${z.name} (${z.value}${z.mode === 'flat' ? ' dB' : ' dB/m'})` }))} onChange={app.setZoneType} />
              </span>
            )}
            <span className="flex items-center gap-1 rounded bg-slate-900/90 px-2 py-1 text-[11px] text-slate-300">
              Heatmap
              <Select width="w-36" value={app.layer} options={LAYERS} onChange={app.setLayer} />
            </span>
          </div>
          <ErrorBoundary label="Plan canvas">
            <PlanCanvas />
          </ErrorBoundary>
          {app.wizardOpen && <CalibrationWizard />}
        </main>
        {/* Side panel: docked on large screens, slide-over drawer below 1024 px */}
        <aside
          className={`${panelOpen ? 'flex' : 'hidden'} absolute inset-y-0 right-0 z-30 w-[min(380px,100%)] flex-col border-l border-slate-800 bg-slate-900 shadow-2xl lg:static lg:flex lg:w-[340px] lg:shrink-0 lg:shadow-none xl:w-[380px]`}
        >
          <button type="button" className="border-b border-slate-800 py-1 text-[11px] text-slate-400 hover:text-white lg:hidden" onClick={() => setPanelOpen(false)}>
            Close panel ✕
          </button>
          <nav className="flex overflow-x-auto border-b border-slate-800">
            {(
              [
                ['diagnostics', 'Diagnostics'],
                ['inspect', 'Inspector'],
                ['optimize', 'Optimize'],
                ['survey', 'Survey'],
                ['floors', 'Floors'],
                ['antennas', 'Antennas'],
                ['settings', 'RF'],
                ['scenarios', 'Share'],
              ] as Array<[Tab, string]>
            ).map(([id, l]) => (
              <button key={id} type="button" onClick={() => setTab(id)} className={`flex-1 whitespace-nowrap px-1.5 py-2 text-[11px] ${tab === id ? 'border-b-2 border-sky-500 text-sky-300' : 'text-slate-400 hover:text-slate-200'}`}>
                {l}
              </button>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ErrorBoundary key={tab} label={`${tab[0].toUpperCase()}${tab.slice(1)} panel`}>
              {tab === 'inspect' && <Inspector />}
              {tab === 'diagnostics' && <DiagnosticsPanel />}
              {tab === 'optimize' && <OptimizerPanel />}
              {tab === 'survey' && <SurveyPanel />}
              {tab === 'floors' && <FloorsPanel />}
              {tab === 'antennas' && <AntennaLibrary />}
              {tab === 'settings' && <SettingsPanel />}
              {tab === 'scenarios' && <ScenarioPanel />}
            </ErrorBoundary>
          </div>
        </aside>
      </div>
      <SelectionAutoTab setTab={setTab} openPanel={() => setPanelOpen(true)} />
    </div>
  );
}

/** Jump to the Inspector when something is selected on the plan. */
function SelectionAutoTab({ setTab, openPanel }: { setTab: (t: Tab) => void; openPanel: () => void }) {
  const { selection } = useApp();
  const [last, setLast] = useState<string | null>(null);
  const key = selection ? `${selection.kind}:${selection.id}` : null;
  if (key !== last) {
    setLast(key);
    if (key)
      queueMicrotask(() => {
        setTab('inspect');
        // On narrow screens only open the drawer for explicit selections, not while dragging.
        if (window.innerWidth >= 1024) return;
        openPanel();
      });
  }
  return null;
}

/** Open a plan passed via #plan=… link or embedded in a standalone file. */
function useSharedPlanLoader() {
  const app = useApp();
  useEffect(() => {
    let cancelled = false;
    const open = (p: Parameters<typeof app.replace>[0], how: string) => {
      app.replace(p);
      app.setStarted(true);
      app.setNotice(`Opened shared plan "${p.name}" (${how}). Changes stay in this browser until you share again.`);
    };
    const emb = embeddedPlan();
    if (emb) {
      open(emb, 'standalone file');
      return;
    }
    const enc = planFromHash(window.location.hash);
    if (!enc) return;
    decodePlan(enc)
      .then((p) => {
        if (cancelled) return;
        open(p, 'share link');
        history.replaceState(null, '', window.location.pathname + window.location.search);
      })
      .catch((e: Error) => !cancelled && app.setNotice(`Could not open shared plan: ${e.message}`));
    return () => {
      cancelled = true;
    };
    // run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
