import { useState } from 'react';
import { useApp } from '../state/store';
import { Badge, Btn, NumberField, Row, Section, Select } from './ui';
import PolarPlot from './PolarPlot';
import { AntennaParseError, parseAntennaFile, patternFromScalar, PRESET_PATTERNS, fileLossDb, type ParsedAntenna } from '../lib/antenna';
import type { DeviceProfile, DeviceRole } from '../lib/types';
import { REGIONS } from '../lib/regulatory';
import { uid } from '../lib/defaults';

const SAMPLE_FILES = ['nrf-omni6-collinear.msi', 'nrf-sp9-sector.csv', 'nrf-s100-pcb.json', 'nrf-w2-whip.s1p', 'nrf-cbl3-pigtail.s2p'];

export default function AntennaLibrary() {
  const { profiles, saveProfile, deleteProfile, project } = useApp();
  const freq = REGIONS[project.regulatory.region].centerFrequencyMHz;
  const [parsed, setParsed] = useState<ParsedAntenna | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Omit<DeviceProfile, 'id' | 'pattern' | 'file'>>({ name: '', company: '', role: 'gateway', txPowerDbm: 20, cableLossDb: 1, noiseFigureDb: 6, bodyLossDb: 0 });
  const [fallback, setFallback] = useState<'file' | 'preset' | 'scalar'>('file');
  const [preset, setPreset] = useState('dipole');
  const [scalar, setScalar] = useState({ peakGainDbi: 3, azBeamwidthDeg: 360, elBeamwidthDeg: 60, frontToBackDb: 20 });
  const [view, setView] = useState<string | null>(null);

  const onFile = async (f: File) => {
    setErr(null);
    setParsed(null);
    try {
      if (f.size > 5 * 1024 * 1024) throw new AntennaParseError('Antenna file larger than 5 MB.');
      const text = await f.text();
      const p = parseAntennaFile(text, f.name, freq);
      setParsed(p);
      const noPattern = !p.pattern.azimuth && !p.pattern.elevation && !p.pattern.grid;
      setFallback(noPattern ? 'preset' : 'file');
      setDraft((d) => ({ ...d, name: p.name ?? f.name.replace(/\.\w+$/, ''), company: p.company ?? d.company }));
    } catch (e) {
      setErr(e instanceof AntennaParseError ? e.message : `Could not read file: ${(e as Error).message}`);
    }
  };

  const effectivePattern = () => {
    if (fallback === 'preset') return PRESET_PATTERNS[preset].pattern;
    if (fallback === 'scalar') return patternFromScalar(scalar);
    return parsed?.pattern ?? PRESET_PATTERNS.isotropic.pattern;
  };

  let scalarErr: string | null = null;
  try {
    if (fallback === 'scalar') patternFromScalar(scalar);
  } catch (e) {
    scalarErr = (e as Error).message;
  }

  const save = () => {
    if (!draft.name.trim()) {
      setErr('Profile name is required.');
      return;
    }
    if (scalarErr) return;
    const pattern = effectivePattern();
    const file = parsed
      ? { ...parsed.info, provides: [...parsed.info.provides, ...(fallback === 'preset' ? [`Pattern: ${PRESET_PATTERNS[preset].label}`] : fallback === 'scalar' ? [`Pattern: scalar ${scalar.peakGainDbi} dBi, ${scalar.azBeamwidthDeg}°×${scalar.elBeamwidthDeg}°`] : [])] }
      : { kind: fallback === 'scalar' ? ('scalar' as const) : ('preset' as const), provides: [fallback === 'scalar' ? `Scalar ${scalar.peakGainDbi} dBi` : PRESET_PATTERNS[preset].label], warnings: [] };
    saveProfile({ ...draft, id: uid('prof'), pattern, file });
    setParsed(null);
    setErr(null);
  };

  const viewed = profiles.find((p) => p.id === view);

  return (
    <div>
      <Section title="Upload vendor antenna file">
        <p className="text-[11px] text-slate-400">
          Pattern tables (.csv / .json az–el), Planet <b>.msi</b>, or Touchstone <b>.s1p/.s2p</b> (S11 return loss / S21 insertion loss at {freq} MHz). Values are linearly interpolated between angles.
        </p>
        <input type="file" accept=".csv,.json,.msi,.pln,.txt,.s1p,.s2p" className="block w-full text-xs text-slate-300 file:mr-2 file:rounded file:border-0 file:bg-sky-700 file:px-2 file:py-1 file:text-xs file:text-white" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        <div className="text-[10px] text-slate-500">
          Sample files (fictional vendor):{' '}
          {SAMPLE_FILES.map((f) => (
            <a key={f} className="mr-2 text-sky-400 hover:underline" href={`./samples/${f}`} download>
              {f}
            </a>
          ))}
        </div>
        {err && <p className="rounded bg-red-950/60 px-2 py-1 text-[11px] text-red-300">⚠ {err}</p>}
        {(parsed || fallback !== 'file') && (
          <div className="space-y-2 rounded border border-slate-700 p-2">
            {parsed && (
              <>
                <div className="flex items-center gap-2 text-[11px]">
                  <Badge tone="info">{parsed.info.kind.toUpperCase()}</Badge>
                  <span className="truncate text-slate-300">{parsed.info.fileName}</span>
                </div>
                <ul className="text-[11px] text-slate-300">
                  {parsed.info.provides.map((p) => (
                    <li key={p}>✓ {p}</li>
                  ))}
                </ul>
                {parsed.info.warnings.map((w) => (
                  <p key={w} className="text-[11px] text-amber-300">
                    ⚠ {w}
                  </p>
                ))}
                {fileLossDb(parsed.info) > 0 && <p className="text-[11px] text-sky-300">+{fileLossDb(parsed.info).toFixed(2)} dB feed loss from file will be added to the link budget.</p>}
              </>
            )}
            <Row label="Pattern source">
              <Select
                value={fallback}
                options={[
                  ...(parsed && (parsed.pattern.azimuth || parsed.pattern.elevation || parsed.pattern.grid) ? [{ value: 'file' as const, label: 'From file' }] : []),
                  { value: 'preset' as const, label: 'Built-in preset' },
                  { value: 'scalar' as const, label: 'Peak gain + beamwidth' },
                ]}
                onChange={setFallback}
              />
            </Row>
            {fallback === 'preset' && (
              <Row label="Preset">
                <Select value={preset} options={Object.entries(PRESET_PATTERNS).map(([k, v]) => ({ value: k, label: v.label }))} onChange={setPreset} />
              </Row>
            )}
            {fallback === 'scalar' && (
              <>
                <Row label="Peak gain">
                  <NumberField value={scalar.peakGainDbi} min={-20} max={30} step={0.1} unit="dBi" onChange={(v) => setScalar({ ...scalar, peakGainDbi: v })} />
                </Row>
                <Row label="Azimuth HPBW (360 = omni)">
                  <NumberField value={scalar.azBeamwidthDeg} min={1} max={360} unit="°" onChange={(v) => setScalar({ ...scalar, azBeamwidthDeg: v })} />
                </Row>
                <Row label="Elevation HPBW">
                  <NumberField value={scalar.elBeamwidthDeg} min={1} max={180} unit="°" onChange={(v) => setScalar({ ...scalar, elBeamwidthDeg: v })} />
                </Row>
                <Row label="Front-to-back">
                  <NumberField value={scalar.frontToBackDb} min={0} max={40} unit="dB" onChange={(v) => setScalar({ ...scalar, frontToBackDb: v })} />
                </Row>
                {scalarErr && <p className="text-[11px] text-red-400">{scalarErr}</p>}
              </>
            )}
            {!scalarErr && <PolarPlot pattern={effectivePattern()} size={140} />}
            <input className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs" placeholder="Profile name (product)" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <input className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs" placeholder="Company" value={draft.company} onChange={(e) => setDraft({ ...draft, company: e.target.value })} />
            <Row label="Use for">
              <Select value={draft.role} options={[{ value: 'gateway' as DeviceRole | 'any', label: 'Gateway' }, { value: 'node', label: 'End node' }, { value: 'any', label: 'Either' }]} onChange={(v) => setDraft({ ...draft, role: v })} />
            </Row>
            <Row label="Default TX power">
              <NumberField value={draft.txPowerDbm} min={-10} max={36} unit="dBm" onChange={(v) => setDraft({ ...draft, txPowerDbm: v })} />
            </Row>
            <Row label="Cable + connector loss">
              <NumberField value={draft.cableLossDb} min={0} max={30} step={0.1} unit="dB" onChange={(v) => setDraft({ ...draft, cableLossDb: v })} />
            </Row>
            <Row label="Receiver noise figure">
              <NumberField value={draft.noiseFigureDb} min={0} max={20} step={0.5} unit="dB" onChange={(v) => setDraft({ ...draft, noiseFigureDb: v })} />
            </Row>
            <Row label="Body / wall-mount loss (nodes)">
              <NumberField value={draft.bodyLossDb} min={0} max={20} step={0.5} unit="dB" onChange={(v) => setDraft({ ...draft, bodyLossDb: v })} />
            </Row>
            <div className="flex gap-1">
              <Btn variant="primary" onClick={save}>
                Save profile
              </Btn>
              <Btn variant="ghost" onClick={() => { setParsed(null); setFallback('file'); }}>
                Cancel
              </Btn>
            </div>
          </div>
        )}
        {!parsed && fallback === 'file' && (
          <Btn onClick={() => setFallback('scalar')}>+ New profile without a file (scalar gain / preset)</Btn>
        )}
      </Section>
      <Section title={`Device / antenna profiles (${profiles.length})`}>
        {profiles.map((p) => (
          <div key={p.id} className="rounded border border-slate-800 p-1.5">
            <div className="flex items-center justify-between gap-1">
              <button type="button" className="truncate text-left text-xs text-slate-200 hover:text-sky-300" onClick={() => setView(view === p.id ? null : p.id)}>
                {p.name}
              </button>
              <div className="flex shrink-0 items-center gap-1">
                <Badge tone={p.role === 'gateway' ? 'info' : 'ok'}>{p.role}</Badge>
                {!p.builtIn && (
                  <button type="button" className="text-[10px] text-red-400" onClick={() => deleteProfile(p.id)}>
                    ✕
                  </button>
                )}
              </div>
            </div>
            <div className="text-[10px] text-slate-500">
              {p.company} · {p.pattern.peakGainDbi.toFixed(1)} dBi · {p.txPowerDbm} dBm · {p.file.kind}
            </div>
          </div>
        ))}
        {viewed && (
          <div className="rounded bg-slate-800/50 p-2">
            <PolarPlot pattern={viewed.pattern} size={140} />
            <ul className="mt-1 text-[10px] text-slate-400">
              {viewed.file.provides.map((x) => (
                <li key={x}>• {x}</li>
              ))}
            </ul>
          </div>
        )}
      </Section>
    </div>
  );
}
