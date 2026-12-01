import { useEffect, useState, type ReactNode } from 'react';

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="border-b border-slate-800 px-3 py-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{title}</h3>
        {right}
      </div>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

export function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="grid grid-cols-[1fr_auto] items-center gap-2 text-xs text-slate-300" title={hint}>
      <span className="truncate">{label}</span>
      <div className="flex items-center gap-1">{children}</div>
    </label>
  );
}

/**
 * Number input that keeps a local text buffer, validates on every keystroke and only commits
 * valid values — invalid input shows an inline message instead of corrupting state.
 */
export function NumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  integer,
  width = 'w-20',
  label,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  integer?: boolean;
  width?: string;
  label?: string;
}) {
  const [text, setText] = useState(String(value));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setText((t) => (Number(t) === value ? t : String(Number.isInteger(value) ? value : +value.toFixed(3))));
  }, [value]);
  const validate = (s: string): string | null => {
    if (s.trim() === '') return 'Required';
    const v = Number(s);
    if (!Number.isFinite(v)) return 'Not a number';
    if (integer && !Number.isInteger(v)) return 'Whole number';
    if (min !== undefined && v < min) return `≥ ${min}`;
    if (max !== undefined && v > max) return `≤ ${max}`;
    return null;
  };
  return (
    <span className="relative inline-flex flex-col items-end">
      <span className="inline-flex items-center gap-1">
        <input
          aria-label={label}
          type="number"
          className={`${width} num rounded border bg-slate-900 px-1.5 py-0.5 text-right text-xs outline-none focus:border-sky-500 ${err ? 'border-red-500' : 'border-slate-700'}`}
          value={text}
          step={step}
          min={min}
          max={max}
          onChange={(e) => {
            setText(e.target.value);
            const er = validate(e.target.value);
            setErr(er);
            if (!er) onChange(Number(e.target.value));
          }}
          onBlur={() => {
            if (err) {
              setText(String(value));
              setErr(null);
            }
          }}
        />
        {unit && <span className="w-8 text-[10px] text-slate-500">{unit}</span>}
      </span>
      {err && <span className="text-[10px] text-red-400">{err}</span>}
    </span>
  );
}

export function Select<T extends string | number>({
  value,
  options,
  onChange,
  width = 'w-40',
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
  width?: string;
}) {
  return (
    <select
      className={`${width} rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-xs outline-none focus:border-sky-500`}
      value={String(value)}
      onChange={(e) => {
        const o = options.find((x) => String(x.value) === e.target.value);
        if (o) onChange(o.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Btn({
  children,
  onClick,
  variant = 'default',
  active,
  disabled,
  title,
  className = '',
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  active?: boolean;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  const base = 'rounded px-2 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
  const v = active
    ? 'bg-sky-600 text-white'
    : variant === 'primary'
      ? 'bg-sky-600 text-white hover:bg-sky-500'
      : variant === 'danger'
        ? 'bg-red-900/60 text-red-200 hover:bg-red-800'
        : variant === 'ghost'
          ? 'text-slate-300 hover:bg-slate-800'
          : 'bg-slate-800 text-slate-200 hover:bg-slate-700';
  return (
    <button type="button" title={title} disabled={disabled} onClick={onClick} className={`${base} ${v} ${className}`}>
      {children}
    </button>
  );
}

export function Badge({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'info'; children: ReactNode }) {
  const c = { ok: 'bg-green-900/50 text-green-300', warn: 'bg-amber-900/50 text-amber-300', bad: 'bg-red-900/50 text-red-300', info: 'bg-sky-900/50 text-sky-300' }[tone];
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${c}`}>{children}</span>;
}

export const fmt = (v: number | undefined | null, d = 1): string => (v === undefined || v === null || !Number.isFinite(v) ? '—' : v.toFixed(d));
