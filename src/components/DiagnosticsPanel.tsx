import { useApp } from '../state/store';
import { Badge, Btn, fmt, Section } from './ui';
import type { Device, SpreadingFactor } from '../lib/types';
import { validateProject } from '../lib/validation';

export default function DiagnosticsPanel() {
  const { project, update, evaluation, setSelection, selection } = useApp();
  const v = validateProject(project);
  if (!evaluation) {
    return (
      <div className="space-y-2 p-3 text-xs">
        {v.blocking.map((b) => (
          <p key={b} className="rounded bg-amber-950/50 px-2 py-1 text-amber-300">
            ⚠ {b}
          </p>
        ))}
      </div>
    );
  }
  const fade = project.phy.fadeMarginDb;
  const ok = evaluation.nodes.filter((n) => n.status === 'ok').length;
  const redOk = evaluation.nodes.filter((n) => n.redundancy >= project.redundancyTarget).length;
  const apply = (deviceId: string, patch: Partial<Device>) => update((p) => ({ ...p, devices: p.devices.map((d) => (d.id === deviceId ? { ...d, ...patch } : d)) }));

  const autoSf = () =>
    update((p) => ({
      ...p,
      devices: p.devices.map((d) => {
        const r = evaluation.nodes.find((n) => n.node.id === d.id);
        if (!r?.link) return d;
        const ul = r.link.uplink.minSf;
        const dl = r.link.downlink.minSf;
        const sf = (ul && dl ? Math.max(ul, dl) : p.phy.sfMax) as SpreadingFactor;
        return { ...d, sf };
      }),
    }));

  const violations = evaluation.compliance.filter((c) => !c.result.compliant);

  return (
    <div>
      <Section title="Summary">
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label="Nodes ≥ fade margin" value={`${ok}/${evaluation.nodes.length}`} tone={ok === evaluation.nodes.length ? 'ok' : 'bad'} />
          <Stat label={`Redundancy ≥ ${project.redundancyTarget}`} value={`${redOk}/${evaluation.nodes.length}`} tone={redOk === evaluation.nodes.length ? 'ok' : 'warn'} />
          <Stat label="Weakest UL margin" value={`${fmt(Math.min(...evaluation.nodes.map((n) => n.link?.uplink.marginDb ?? -999)))} dB`} tone="info" />
        </div>
        <Btn onClick={autoSf} title="Set every node to the lowest SF that meets the fade margin (both directions)">
          ⚡ ADR-style: assign min viable SF to all nodes
        </Btn>
      </Section>
      {(v.blocking.length > 0 || v.warnings.length > 0 || evaluation.errors.length > 0) && (
        <Section title="Input checks">
          {[...v.blocking, ...evaluation.errors].map((b) => (
            <p key={b} className="text-[11px] text-red-300">
              ✕ {b}
            </p>
          ))}
          {v.warnings.map((b) => (
            <p key={b} className="text-[11px] text-amber-300">
              ⚠ {b}
            </p>
          ))}
        </Section>
      )}
      {violations.length > 0 && (
        <Section title="Regulatory warnings">
          {violations.map((c) =>
            c.result.warnings.map((w) => (
              <p key={c.device.id + w} className="text-[11px] text-red-300">
                <button type="button" className="font-semibold hover:underline" onClick={() => setSelection({ kind: 'device', id: c.device.id })}>
                  {c.device.name}
                </button>
                : {w}
              </p>
            )),
          )}
        </Section>
      )}
      <Section title="Unreachable / low-margin nodes (weakest first)">
        {evaluation.nodes.map((r) => (
          <div key={r.node.id} className={`rounded border p-2 ${selection?.id === r.node.id ? 'border-sky-600' : 'border-slate-800'}`}>
            <div className="flex items-center justify-between gap-2">
              <button type="button" className="truncate text-left text-xs font-medium text-slate-100 hover:text-sky-300" onClick={() => setSelection({ kind: 'device', id: r.node.id })}>
                {r.node.name}
              </button>
              <Badge tone={r.status === 'ok' ? 'ok' : r.status === 'low' ? 'warn' : 'bad'}>{r.status === 'ok' ? 'OK' : r.status === 'low' ? 'LOW MARGIN' : 'UNREACHABLE'}</Badge>
            </div>
            <div className="num mt-1 grid grid-cols-4 gap-1 text-[10px] text-slate-400">
              <span>UL {fmt(r.link?.uplink.marginDb)} dB</span>
              <span>DL {fmt(r.link?.downlink.marginDb)} dB</span>
              <span>SF{r.sf} → {r.link?.uplink.minSf ? `SF${r.link.uplink.minSf}` : '✕'}</span>
              <span>{r.redundancy} GW</span>
            </div>
            <div className="text-[10px] text-slate-500">
              via {r.gatewayName} · target {fade} dB · {fmt(r.link?.distance3dM)} m
            </div>
            {r.suggestions.length > 0 && (
              <ul className="mt-1 space-y-1">
                {r.suggestions.map((s, i) => (
                  <li key={i} className="flex items-start justify-between gap-1 text-[11px] text-slate-300">
                    <span>→ {s.text}</span>
                    {s.apply && (
                      <button type="button" className="shrink-0 rounded bg-sky-800 px-1.5 text-[10px] text-white hover:bg-sky-700" onClick={() => apply(s.apply!.deviceId, s.apply!.patch)}>
                        Apply
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </Section>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone: 'ok' | 'bad' | 'warn' | 'info' }) {
  const c = { ok: 'text-green-300', bad: 'text-red-300', warn: 'text-amber-300', info: 'text-sky-300' }[tone];
  return (
    <div className="rounded bg-slate-800/60 p-1.5">
      <div className={`num text-sm font-semibold ${c}`}>{value}</div>
      <div className="text-[9px] text-slate-400">{label}</div>
    </div>
  );
}
