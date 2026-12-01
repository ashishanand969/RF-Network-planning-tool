import { useState } from 'react';
import { useApp } from '../state/store';
import { Badge, Btn, NumberField, Row, Section } from './ui';
import { detectDraftWalls, planImageFromFile } from './imageTools';
import type { FloorLayer, Project } from '../lib/types';
import { uid } from '../lib/defaults';

export const floorName = (p: Project, f: number): string =>
  f === 0 ? 'Ground (F0)' : ((p.floors ?? []).find((l) => l.floor === f)?.name ?? `Floor ${f}`);

export function allFloors(p: Project): number[] {
  const s = new Set<number>([0, ...(p.floors ?? []).map((f) => f.floor), ...p.devices.map((d) => d.floor)]);
  return [...s].sort((a, b) => b - a);
}

export default function FloorsPanel() {
  const app = useApp();
  const { project, update, activeFloor, setActiveFloor } = app;
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ppm = project.pixelsPerMeter ?? 0;
  const layer = (project.floors ?? []).find((f) => f.floor === activeFloor);
  const floors = allFloors(project);

  const patchLayer = (patch: Partial<FloorLayer>) =>
    update((p) => ({ ...p, floors: (p.floors ?? []).map((f) => (f.floor === activeFloor ? { ...f, ...patch } : f)) }));

  const addFloor = (dir: 1 | -1) => {
    const f = dir > 0 ? Math.max(...floors) + 1 : Math.min(...floors) - 1;
    update((p) => ({ ...p, floors: [...(p.floors ?? []), { floor: f, name: f > 0 ? `Floor ${f}` : `Basement ${-f}`, image: null, scale: 1, offsetPx: { x: 0, y: 0 } }] }));
    setActiveFloor(f);
  };

  const removeFloor = () => {
    if (activeFloor === 0) return;
    const n = project.walls.filter((w) => (w.floor ?? 0) === activeFloor).length + project.devices.filter((d) => d.floor === activeFloor).length;
    if (n && !window.confirm(`Delete ${floorName(project, activeFloor)} and its ${n} wall(s)/device(s)? (Undo with ⌘Z)`)) return;
    update((p) => ({
      ...p,
      floors: (p.floors ?? []).filter((f) => f.floor !== activeFloor),
      walls: p.walls.filter((w) => (w.floor ?? 0) !== activeFloor),
      zones: p.zones.filter((z) => (z.floor ?? 0) !== activeFloor),
      devices: p.devices.filter((d) => d.floor !== activeFloor),
    }));
    setActiveFloor(0);
  };

  const copyWallsFrom = (src: number) =>
    update((p) => ({
      ...p,
      walls: [...p.walls, ...p.walls.filter((w) => (w.floor ?? 0) === src && !w.draft).map((w) => ({ ...w, id: uid('w'), floor: activeFloor }))],
    }));

  return (
    <div>
      <Section title="Storeys">
        <div className="space-y-1">
          {floors.map((f) => {
            const walls = project.walls.filter((w) => (w.floor ?? 0) === f).length;
            const devs = project.devices.filter((d) => d.floor === f);
            return (
              <button
                key={f}
                type="button"
                onClick={() => setActiveFloor(f)}
                className={`flex w-full items-center justify-between rounded border px-2 py-1.5 text-left text-xs ${f === activeFloor ? 'border-sky-600 bg-sky-950/40 text-sky-100' : 'border-slate-800 text-slate-300 hover:border-slate-600'}`}
              >
                <span>{floorName(project, f)}</span>
                <span className="flex gap-1">
                  <Badge tone="info">{walls} walls</Badge>
                  <Badge tone="info">{devs.filter((d) => d.role === 'gateway').length} GW</Badge>
                  <Badge tone="ok">{devs.filter((d) => d.role === 'node').length} nodes</Badge>
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-1">
          <Btn onClick={() => addFloor(1)}>+ Floor above</Btn>
          <Btn onClick={() => addFloor(-1)}>+ Basement</Btn>
          {activeFloor !== 0 && (
            <Btn variant="danger" onClick={removeFloor}>
              Delete this floor
            </Btn>
          )}
        </div>
        <Row label="Slab loss between floors">
          <NumberField value={project.propagation.slabLossDb} min={0} max={40} unit="dB" onChange={(v) => update((p) => ({ ...p, propagation: { ...p.propagation, slabLossDb: v } }))} />
        </Row>
        <Row label="Storey height">
          <NumberField value={project.propagation.floorHeightM} min={2} max={10} step={0.1} unit="m" onChange={(v) => update((p) => ({ ...p, propagation: { ...p.propagation, floorHeightM: v } }))} />
        </Row>
        <p className="text-[10px] text-slate-500">
          New walls, zones and devices go on the floor you are viewing. Links between floors add slab loss per storey and count each storey’s walls at half weight. The heatmap shows coverage for a sensor on the viewed floor.
        </p>
      </Section>

      {activeFloor !== 0 && layer && (
        <Section title={`${floorName(project, activeFloor)} layout`}>
          <input className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs" value={layer.name} onChange={(e) => patchLayer({ name: e.target.value })} />
          <label className="block cursor-pointer rounded border border-dashed border-slate-600 px-2 py-2 text-center text-xs text-slate-300 hover:border-sky-500">
            {layer.image ? `Replace image (${layer.image.fileName})` : 'Upload this floor’s plan (PNG/JPG/SVG)'}
            <input
              type="file"
              accept=".png,.jpg,.jpeg,.svg"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setErr(null);
                try {
                  const image = await planImageFromFile(f);
                  // default: fit the same pixel width as the ground floor image
                  const scale = project.image ? project.image.width / image.width : 1;
                  patchLayer({ image, scale });
                } catch (er) {
                  setErr((er as Error).message);
                }
              }}
            />
          </label>
          {!layer.image && <p className="text-[10px] text-slate-500">Without its own image the ground-floor plan is shown dimmed — fine when storeys share a footprint.</p>}
          {layer.image && ppm > 0 && (
            <>
              <Row label="This image’s pixels per metre">
                <NumberField value={+(ppm / layer.scale).toFixed(3)} min={0.01} step={0.5} unit="px/m" onChange={(v) => v > 0 && patchLayer({ scale: ppm / v })} />
              </Row>
              <Row label="Offset X (align to ground floor)">
                <NumberField value={+(layer.offsetPx.x / ppm).toFixed(2)} step={0.1} min={-1000} max={1000} unit="m" onChange={(v) => patchLayer({ offsetPx: { ...layer.offsetPx, x: v * ppm } })} />
              </Row>
              <Row label="Offset Y">
                <NumberField value={+(layer.offsetPx.y / ppm).toFixed(2)} step={0.1} min={-1000} max={1000} unit="m" onChange={(v) => patchLayer({ offsetPx: { ...layer.offsetPx, y: v * ppm } })} />
              </Row>
              <p className="text-[10px] text-slate-500">Ground floor is ghosted underneath — line up a stair core or exterior corner.</p>
              <Btn
                disabled={busy}
                onClick={async () => {
                  if (!layer.image) return;
                  setBusy(true);
                  try {
                    const dw = await detectDraftWalls(layer.image);
                    const tx = (q: { x: number; y: number }) => ({ x: layer.offsetPx.x + q.x * layer.scale, y: layer.offsetPx.y + q.y * layer.scale });
                    update((p) => ({
                      ...p,
                      walls: [...p.walls.filter((w) => !(w.draft && (w.floor ?? 0) === activeFloor)), ...dw.map((w) => ({ ...w, a: tx(w.a), b: tx(w.b), floor: activeFloor }))],
                    }));
                  } catch (er) {
                    setErr((er as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? 'Detecting…' : 'Auto-detect walls on this floor'}
              </Btn>
            </>
          )}
          <div className="flex flex-wrap gap-1">
            {floors
              .filter((f) => f !== activeFloor)
              .map((f) => (
                <Btn key={f} variant="ghost" onClick={() => copyWallsFrom(f)}>
                  Copy walls from {floorName(project, f)}
                </Btn>
              ))}
          </div>
          {project.walls.some((w) => w.draft && (w.floor ?? 0) === activeFloor) && (
            <Btn variant="primary" onClick={() => update((p) => ({ ...p, walls: p.walls.map((w) => ((w.floor ?? 0) === activeFloor ? { ...w, draft: false } : w)) }))}>
              Accept this floor’s draft walls
            </Btn>
          )}
          {err && <p className="text-[11px] text-red-300">⚠ {err}</p>}
        </Section>
      )}
    </div>
  );
}
