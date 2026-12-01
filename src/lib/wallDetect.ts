/**
 * Lightweight client-side draft wall detection.
 *  1. Luma → binary mask with Otsu threshold (dark = wall ink).
 *  2. Horizontal and vertical run-length extraction (runs ≥ minRunPx).
 *  3. Stack adjacent-row runs that overlap into thick bands → one centreline segment.
 *  4. Merge collinear segments separated by small gaps (doorway-sized gaps are kept).
 *  5. Drop filled blobs (bands thicker than ~40 % of their length — fireplaces, solid columns).
 *  6. Join corners: snap endpoints onto perpendicular wall centrelines so L/T junctions meet
 *     exactly instead of overshooting by half a wall thickness or leaving gaps.
 *  7. Material guess relative to the *median* wall thickness, with the outer envelope
 *     treated as exterior wall (see assignMaterials).
 *  8. Diagonal walls: axis walls are erased from the mask, then a Hough transform with
 *     greedy peak extraction finds thick straight strokes at non-axis angles (≥ 10° off).
 */
import type { Vec2 } from './types';

export interface ImageLike {
  width: number;
  height: number;
  /** RGBA bytes */
  data: Uint8ClampedArray | Uint8Array;
}

export interface DetectedWall {
  a: Vec2;
  b: Vec2;
  thicknessPx: number;
}

export interface DetectOptions {
  /** Minimum run length as a fraction of the larger image side (default 0.02). */
  minRunFrac?: number;
  /** Minimum stroke thickness (px) to count as a wall (filters hairlines/text). */
  minThicknessPx?: number;
  /** Max gap (px) bridged when merging collinear segments. */
  mergeGapPx?: number;
  /** Override the Otsu threshold (0–255). */
  threshold?: number;
  /** Also detect diagonal walls (default true). */
  diagonals?: boolean;
}

export function otsuThreshold(gray: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  return thr;
}

export function toGray(img: ImageLike): Uint8Array {
  const g = new Uint8Array(img.width * img.height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) {
    const a = img.data[j + 3] / 255;
    // Transparent pixels → white background
    const r = img.data[j] * a + 255 * (1 - a);
    const gg = img.data[j + 1] * a + 255 * (1 - a);
    const b = img.data[j + 2] * a + 255 * (1 - a);
    g[i] = (0.299 * r + 0.587 * gg + 0.114 * b) | 0;
  }
  return g;
}

interface Run {
  line: number;
  start: number;
  end: number;
}

function extractRuns(mask: Uint8Array, w: number, h: number, horizontal: boolean, minRun: number): Run[] {
  const runs: Run[] = [];
  const outer = horizontal ? h : w;
  const inner = horizontal ? w : h;
  for (let o = 0; o < outer; o++) {
    let s = -1;
    for (let i = 0; i <= inner; i++) {
      const on = i < inner && mask[horizontal ? o * w + i : i * w + o] === 1;
      if (on && s < 0) s = i;
      else if (!on && s >= 0) {
        if (i - s >= minRun) runs.push({ line: o, start: s, end: i - 1 });
        s = -1;
      }
    }
  }
  return runs;
}

interface Band {
  lines: number[];
  start: number;
  end: number;
  lastLine: number;
}

/** Stack runs on consecutive lines with ≥ 60 % mutual overlap into bands. */
function bandsFromRuns(runs: Run[]): Band[] {
  const open: Band[] = [];
  const done: Band[] = [];
  runs.sort((a, b) => a.line - b.line || a.start - b.start);
  for (const r of runs) {
    let matched: Band | null = null;
    for (const b of open) {
      if (b.lastLine !== r.line - 1 && b.lastLine !== r.line) continue;
      // Rows/columns of the same wall have near-identical extents. Requiring overlap relative to
      // the *longer* run stops a perpendicular wall's short cross-sections from stacking onto
      // this band (which would make it look like a filled blob and get discarded).
      const ov = Math.min(b.end, r.end) - Math.max(b.start, r.start);
      const maxLen = Math.max(b.end - b.start, r.end - r.start);
      if (ov >= 0.6 * maxLen) {
        matched = b;
        break;
      }
    }
    if (matched) {
      matched.lines.push(r.line);
      matched.start = Math.min(matched.start, r.start);
      matched.end = Math.max(matched.end, r.end);
      matched.lastLine = r.line;
    } else open.push({ lines: [r.line], start: r.start, end: r.end, lastLine: r.line });
    // retire bands that can no longer grow
    for (let i = open.length - 1; i >= 0; i--) {
      if (open[i].lastLine < r.line - 1) done.push(...open.splice(i, 1));
    }
  }
  return done.concat(open);
}

function mergeCollinear(segs: DetectedWall[], horizontal: boolean, gap: number, tol: number): DetectedWall[] {
  const key = (s: DetectedWall) => (horizontal ? s.a.y : s.a.x);
  const lo = (s: DetectedWall) => (horizontal ? Math.min(s.a.x, s.b.x) : Math.min(s.a.y, s.b.y));
  const hi = (s: DetectedWall) => (horizontal ? Math.max(s.a.x, s.b.x) : Math.max(s.a.y, s.b.y));
  const sorted = [...segs].sort((a, b) => key(a) - key(b) || lo(a) - lo(b));
  const out: DetectedWall[] = [];
  for (const s of sorted) {
    const prev = out.find((o) => Math.abs(key(o) - key(s)) <= tol && lo(s) <= hi(o) + gap && hi(s) >= lo(o) - gap);
    if (prev) {
      const k = (key(prev) + key(s)) / 2;
      const l = Math.min(lo(prev), lo(s));
      const h = Math.max(hi(prev), hi(s));
      prev.thicknessPx = Math.max(prev.thicknessPx, s.thicknessPx);
      if (horizontal) {
        prev.a = { x: l, y: k };
        prev.b = { x: h, y: k };
      } else {
        prev.a = { x: k, y: l };
        prev.b = { x: k, y: h };
      }
    } else out.push({ a: { ...s.a }, b: { ...s.b }, thicknessPx: s.thicknessPx });
  }
  return out;
}

export function detectWalls(img: ImageLike, opts: DetectOptions = {}): DetectedWall[] {
  const { width: w, height: h } = img;
  if (!(w > 0 && h > 0)) throw new RangeError('Image has zero size');
  const gray = toGray(img);
  const thr = opts.threshold ?? Math.min(otsuThreshold(gray), 160);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) mask[i] = gray[i] <= thr ? 1 : 0;
  const minRun = Math.max(8, Math.round(Math.max(w, h) * (opts.minRunFrac ?? 0.02)));
  const minThick = opts.minThicknessPx ?? 2;
  const gap = opts.mergeGapPx ?? Math.max(3, Math.round(minRun * 0.25));
  const result: DetectedWall[] = [];
  for (const horizontal of [true, false]) {
    const bands = bandsFromRuns(extractRuns(mask, w, h, horizontal, minRun));
    const segs: DetectedWall[] = [];
    for (const b of bands) {
      const thick = b.lines.length;
      if (thick < minThick) continue;
      // Very thick "bands" are filled areas (fireplaces, solid columns), not walls.
      if (thick > (b.end - b.start) * 0.4) continue;
      const mid = (Math.min(...b.lines) + Math.max(...b.lines)) / 2;
      segs.push(
        horizontal
          ? { a: { x: b.start, y: mid }, b: { x: b.end, y: mid }, thicknessPx: thick }
          : { a: { x: mid, y: b.start }, b: { x: mid, y: b.end }, thicknessPx: thick },
      );
    }
    result.push(...mergeCollinear(segs, horizontal, gap, 3));
  }
  // Diagonal pass on whatever ink the axis walls did not explain.
  const axisMed = medianThickness(result);
  if (opts.diagonals !== false) {
    const residual = mask.slice();
    for (const s of result) eraseBand(residual, w, h, s.a, s.b, s.thicknessPx / 2 + 2);
    result.push(...detectDiagonal(residual, mask, w, h, { minRun, minThick: Math.max(minThick, axisMed * 0.5), gap }));
  }
  // Drop thin fixture lines (counters, tub outlines) much thinner than the typical wall.
  const med = medianThickness(result);
  const kept = result.filter((s) => s.thicknessPx >= Math.max(minThick, med * 0.35));
  const tol = Math.max(3, med * 1.2);
  const joined = joinCorners(kept, tol);
  // Text filter: glyph strokes are short and only touch each other; real short stubs (door
  // jambs, closet returns) hang off the wall network. Keep connected groups that contain at
  // least one long wall.
  return keepAnchoredGroups(joined, minRun * 4, tol * 1.5);
}

function keepAnchoredGroups(segs: DetectedWall[], longPx: number, tol: number): DetectedWall[] {
  const parent = segs.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (touches(segs[i], segs[j], tol)) parent[find(i)] = find(j);
    }
  }
  const anchored = new Set<number>();
  segs.forEach((s, i) => {
    if (segLen(s) > longPx) anchored.add(find(i));
  });
  return segs.filter((_, i) => anchored.has(find(i)));
}

const segLen = (s: DetectedWall) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);

function distToSeg(p: Vec2, s: DetectedWall): number {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / l2));
  return Math.hypot(p.x - (s.a.x + t * dx), p.y - (s.a.y + t * dy));
}

function touches(s: DetectedWall, o: DetectedWall, tol: number): boolean {
  return distToSeg(s.a, o) <= tol || distToSeg(s.b, o) <= tol || distToSeg(o.a, s) <= tol || distToSeg(o.b, s) <= tol;
}

/** Length-weighted median stroke thickness of the detected segments. */
export function medianThickness(segs: DetectedWall[]): number {
  if (!segs.length) return 0;
  const items = segs.map((s) => ({ t: s.thicknessPx, l: Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) })).sort((a, b) => a.t - b.t);
  const total = items.reduce((a, b) => a + b.l, 0);
  let acc = 0;
  for (const it of items) {
    acc += it.l;
    if (acc >= total / 2) return it.t;
  }
  return items[items.length - 1].t;
}

const isH = (s: DetectedWall) => Math.abs(s.a.y - s.b.y) < 1e-6;
const isV = (s: DetectedWall) => Math.abs(s.a.x - s.b.x) < 1e-6;
const isAxis = (s: DetectedWall) => isH(s) || isV(s);

/**
 * Snap each endpoint of an axis-aligned segment onto the centreline of a perpendicular
 * segment within `tol` px, extending the perpendicular one if the junction lies just past its end.
 */
export function joinCorners(segs: DetectedWall[], tol: number): DetectedWall[] {
  const out = segs.map((s) => ({ a: { ...s.a }, b: { ...s.b }, thicknessPx: s.thicknessPx }));
  for (const s of out) {
    if (!isAxis(s)) continue;
    const h = isH(s);
    for (const end of ['a', 'b'] as const) {
      const e = s[end];
      let best: { seg: DetectedWall; d: number } | null = null;
      for (const p of out) {
        if (p === s || !isAxis(p) || isH(p) === h) continue;
        // p is perpendicular: for horizontal s, p is vertical at x = p.a.x spanning y
        const line = h ? p.a.x : p.a.y;
        const lo = h ? Math.min(p.a.y, p.b.y) : Math.min(p.a.x, p.b.x);
        const hi = h ? Math.max(p.a.y, p.b.y) : Math.max(p.a.x, p.b.x);
        const along = h ? e.x : e.y;
        const cross = h ? e.y : e.x;
        const d = Math.abs(along - line);
        if (d > tol || cross < lo - tol || cross > hi + tol) continue;
        if (!best || d < best.d) best = { seg: p, d };
      }
      if (!best) continue;
      const p = best.seg;
      if (h) {
        e.x = p.a.x;
        // extend the vertical wall to meet this horizontal one (closes L-corners)
        if (e.y < Math.min(p.a.y, p.b.y)) (p.a.y < p.b.y ? p.a : p.b).y = e.y;
        if (e.y > Math.max(p.a.y, p.b.y)) (p.a.y > p.b.y ? p.a : p.b).y = e.y;
      } else {
        e.y = p.a.y;
        if (e.x < Math.min(p.a.x, p.b.x)) (p.a.x < p.b.x ? p.a : p.b).x = e.x;
        if (e.x > Math.max(p.a.x, p.b.x)) (p.a.x > p.b.x ? p.a : p.b).x = e.x;
      }
    }
  }
  // Diagonal endpoints snap onto the nearest point of any other wall (closes chamfered corners).
  for (const s of out) {
    if (isAxis(s)) continue;
    for (const end of ['a', 'b'] as const) {
      const e = s[end];
      let best: { p: Vec2; d: number } | null = null;
      for (const o of out) {
        if (o === s) continue;
        const c = closestOnSeg(e, o);
        if (c.d <= tol * 1.5 && (!best || c.d < best.d)) best = c;
      }
      if (best) s[end] = { x: best.p.x, y: best.p.y };
    }
  }
  return out.filter((s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) > 2);
}

function closestOnSeg(p: Vec2, s: DetectedWall): { p: Vec2; d: number } {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / l2));
  const q = { x: s.a.x + t * dx, y: s.a.y + t * dy };
  return { p: q, d: Math.hypot(p.x - q.x, p.y - q.y) };
}

/** Zero a band of half-width `half` around segment a→b in `m`. */
function eraseBand(m: Uint8Array, w: number, h: number, a: Vec2, b: Vec2, half: number, onErase?: (x: number, y: number) => void): void {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  if (L < 1e-6) return;
  const dx = (b.x - a.x) / L;
  const dy = (b.y - a.y) / L;
  for (let t = -half; t <= L + half; t += 0.5) {
    for (let k = -half; k <= half; k += 0.5) {
      const x = Math.round(a.x + dx * t - dy * k);
      const y = Math.round(a.y + dy * t + dx * k);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const i = y * w + x;
      if (m[i]) {
        m[i] = 0;
        onErase?.(x, y);
      }
    }
  }
}

/**
 * Hough transform over the residual mask (axis walls removed). Peaks are extracted greedily:
 * walk along the peak line to find continuous runs, measure stroke thickness across the run on
 * the original mask, accept thick straight strokes, erase them and un-vote their pixels.
 */
function detectDiagonal(
  res: Uint8Array,
  mask: Uint8Array,
  w: number,
  h: number,
  o: { minRun: number; minThick: number; gap: number },
): DetectedWall[] {
  const thetas: number[] = [];
  for (let t = 0; t < 180; t++) if (Math.min(t, Math.abs(t - 90), 180 - t) >= 10) thetas.push(t);
  const cs = thetas.map((t) => Math.cos((t * Math.PI) / 180));
  const sn = thetas.map((t) => Math.sin((t * Math.PI) / 180));
  const diag = Math.hypot(w, h);
  const rhoRes = 2;
  const nRho = Math.ceil((2 * diag) / rhoRes) + 2;
  const acc = new Int32Array(thetas.length * nRho);
  const vote = (x: number, y: number, sgn: number) => {
    for (let ti = 0; ti < thetas.length; ti++) {
      const bin = Math.round((x * cs[ti] + y * sn[ti] + diag) / rhoRes);
      acc[ti * nRho + bin] += sgn;
    }
  };
  let count = 0;
  for (let i = 0; i < res.length; i++) if (res[i]) count++;
  if (count === 0 || count > 600_000) return [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (res[y * w + x]) vote(x, y, 1);

  const out: DetectedWall[] = [];
  const threshold = Math.round(o.minRun * rhoRes * 0.7);
  const dark = (m: Uint8Array, x: number, y: number) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    return xi >= 0 && yi >= 0 && xi < w && yi < h && m[yi * w + xi] === 1;
  };
  for (let iter = 0; iter < 60; iter++) {
    let best = -1;
    let bestV = threshold - 1;
    for (let i = 0; i < acc.length; i++) if (acc[i] > bestV) {
      bestV = acc[i];
      best = i;
    }
    if (best < 0) break;
    const ti = Math.floor(best / nRho);
    const rho = (best % nRho) * rhoRes - diag;
    const n = { x: cs[ti], y: sn[ti] };
    const d = { x: -n.y, y: n.x };
    const p0 = { x: n.x * rho, y: n.y * rho };
    // walk the full visible extent of the line
    const T = diag;
    const runs: Array<[number, number]> = [];
    let start: number | null = null;
    let lastHit = -1e9;
    for (let t = -T; t <= T; t += 1) {
      const x = p0.x + d.x * t;
      const y = p0.y + d.y * t;
      const hit = dark(res, x, y) || dark(res, x + n.x, y + n.y) || dark(res, x - n.x, y - n.y);
      if (hit) {
        if (start === null) start = t;
        lastHit = t;
      } else if (start !== null && t - lastHit > o.gap) {
        runs.push([start, lastHit]);
        start = null;
      }
    }
    if (start !== null) runs.push([start, lastHit]);
    let accepted = false;
    for (const [t0, t1] of runs) {
      const L = t1 - t0;
      if (L < o.minRun) continue;
      // thickness + centre refinement across 7 samples
      const thick: number[] = [];
      const offs: number[] = [];
      for (let k = 1; k <= 7; k++) {
        const t = t0 + (L * k) / 8;
        const cx = p0.x + d.x * t;
        const cy = p0.y + d.y * t;
        if (!dark(mask, cx, cy)) continue;
        let plus = 0;
        while (plus < 80 && dark(mask, cx + n.x * (plus + 1), cy + n.y * (plus + 1))) plus++;
        let minus = 0;
        while (minus < 80 && dark(mask, cx - n.x * (minus + 1), cy - n.y * (minus + 1))) minus++;
        // measured across the normal; convert to true stroke width is the same (normal ⟂ line)
        thick.push(plus + minus + 1);
        offs.push((plus - minus) / 2);
      }
      if (thick.length < 4) continue;
      thick.sort((a, b) => a - b);
      offs.sort((a, b) => a - b);
      const tk = thick[Math.floor(thick.length / 2)];
      const off = offs[Math.floor(offs.length / 2)];
      if (tk < o.minThick || tk > L * 0.4) continue;
      const a = { x: p0.x + d.x * t0 + n.x * off, y: p0.y + d.y * t0 + n.y * off };
      const b = { x: p0.x + d.x * t1 + n.x * off, y: p0.y + d.y * t1 + n.y * off };
      out.push({ a, b, thicknessPx: tk });
      eraseBand(res, w, h, a, b, tk / 2 + 2, (x, y) => vote(x, y, -1));
      accepted = true;
    }
    if (!accepted) {
      // suppress this peak's neighbourhood so we move on
      for (let dt = -2; dt <= 2; dt++) {
        const tt = ti + dt;
        if (tt < 0 || tt >= thetas.length) continue;
        for (let db = -4; db <= 4; db++) {
          const bb = (best % nRho) + db;
          if (bb >= 0 && bb < nRho) acc[tt * nRho + bb] = -1e9;
        }
      }
    }
  }
  return out;
}

/**
 * Material guess per segment. A wall is "exterior" when a ray
 * cast perpendicular to it on at least one side reaches the plan edge at all three sample points without crossing another
 * detected wall (works for L/T-shaped buildings, not just the bounding box). Exterior walls and
 * walls ≥ 1.4× the median thickness get `exterior`; the rest get `interior`.
 * Users confirm or bulk-reassign in calibration step 2.
 */
export function assignMaterials(segs: DetectedWall[], exterior = 'brick', interior = 'drywall'): string[] {
  if (!segs.length) return [];
  const med = medianThickness(segs);
  const escapes = (p: Vec2, dir: Vec2, self: DetectedWall): boolean => {
    // ray p + u·dir (u > 0) vs every other segment
    for (const o of segs) {
      if (o === self) continue;
      const ex = o.b.x - o.a.x;
      const ey = o.b.y - o.a.y;
      const den = dir.x * ey - dir.y * ex;
      if (Math.abs(den) < 1e-9) continue;
      const qx = o.a.x - p.x;
      const qy = o.a.y - p.y;
      const u = (qx * ey - qy * ex) / den;
      const v = (qx * dir.y - qy * dir.x) / den;
      if (u > 1e-6 && v >= -1e-6 && v <= 1 + 1e-6) return false;
    }
    return true;
  };
  return segs.map((s) => {
    if (s.thicknessPx >= med * 1.4) return exterior;
    const L = Math.max(1e-9, Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y));
    const nx = -(s.b.y - s.a.y) / L;
    const ny = (s.b.x - s.a.x) / L;
    const dirs: Vec2[] = [{ x: nx, y: ny }, { x: -nx, y: -ny }];
    let votes = 0;
    for (const t of [0.25, 0.5, 0.75]) {
      const p = { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t };
      if (dirs.some((d) => escapes(p, d, s))) votes++;
    }
    return votes === 3 ? exterior : interior;
  });
}
