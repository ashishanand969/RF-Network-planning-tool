import type { AntennaPattern } from '../lib/types';
import { compilePattern } from '../lib/antenna';
import { headingVector } from '../lib/geometry';

/** Azimuth (compass, rotated by heading) and elevation (side view) polar cuts, 30 dB dynamic range. */
export default function PolarPlot({ pattern, headingDeg = 0, downtiltDeg = 0, size = 140 }: { pattern: AntennaPattern; headingDeg?: number; downtiltDeg?: number; size?: number }) {
  const g = compilePattern(pattern);
  const R = size / 2 - 12;
  const c = size / 2;
  const range = 30;
  const rr = (rel: number) => R * Math.max(0, 1 + rel / range);
  const az: string[] = [];
  for (let a = 0; a <= 360; a += 3) {
    const rel = g(a, downtiltDeg) - pattern.peakGainDbi;
    const v = headingVector(a + headingDeg);
    az.push(`${(c + v.x * rr(rel)).toFixed(1)},${(c + v.y * rr(rel)).toFixed(1)}`);
  }
  const el: string[] = [];
  for (let e = -180; e <= 180; e += 3) {
    // side view: right = boresight, up = +elevation; back half mirrors az=180
    const front = Math.abs(e) <= 90;
    const elev = front ? e : e > 0 ? 180 - e : -180 - e;
    const rel = g(front ? 0 : 180, elev + downtiltDeg) - pattern.peakGainDbi;
    const ang = (e * Math.PI) / 180;
    el.push(`${(c + Math.cos(ang) * rr(rel)).toFixed(1)},${(c - Math.sin(ang) * rr(rel)).toFixed(1)}`);
  }
  const rings = [0, -10, -20].map((d) => rr(d));
  const Plot = ({ pts, title, color }: { pts: string[]; title: string; color: string }) => (
    <svg width={size} height={size} className="shrink-0">
      {rings.map((r, i) => (
        <circle key={i} cx={c} cy={c} r={r} fill="none" stroke="#334155" strokeDasharray={i ? '2 3' : undefined} />
      ))}
      <line x1={c - R} y1={c} x2={c + R} y2={c} stroke="#1e293b" />
      <line x1={c} y1={c - R} x2={c} y2={c + R} stroke="#1e293b" />
      <polygon points={pts.join(' ')} fill={color + '33'} stroke={color} strokeWidth={1.5} />
      <text x={4} y={11} fontSize={9} fill="#94a3b8">
        {title}
      </text>
      <text x={size - 4} y={size - 4} fontSize={9} fill="#64748b" textAnchor="end">
        {pattern.peakGainDbi.toFixed(1)} dBi pk
      </text>
    </svg>
  );
  return (
    <div className="flex gap-2">
      <Plot pts={az} title={`Azimuth (N up, hdg ${headingDeg.toFixed(0)}°)`} color="#38bdf8" />
      <Plot pts={el} title="Elevation (side)" color="#a78bfa" />
    </div>
  );
}
