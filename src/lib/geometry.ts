/** Pure 2-D geometry helpers: ray–wall intersection, polygon clipping, bearings, snapping. */
import type { Vec2 } from './types';

export const EPS = 1e-9;

export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export const deg2rad = (d: number): number => (d * Math.PI) / 180;
export const rad2deg = (r: number): number => (r * 180) / Math.PI;

/** Normalise any angle to [0, 360). */
export function wrap360(deg: number): number {
  const r = deg % 360;
  return r < 0 ? r + 360 : r;
}

/** Normalise any angle to (−180, 180]. */
export function wrap180(deg: number): number {
  const r = wrap360(deg);
  return r > 180 ? r - 360 : r;
}

/** Compass bearing from `from` to `to` (0° = up/−y, clockwise). */
export function bearingDeg(from: Vec2, to: Vec2): number {
  return wrap360(rad2deg(Math.atan2(to.x - from.x, -(to.y - from.y))));
}

/** Unit vector for a compass heading. */
export function headingVector(deg: number): Vec2 {
  const r = deg2rad(deg);
  return { x: Math.sin(r), y: -Math.cos(r) };
}

export interface SegmentHit {
  /** Parameter along the ray segment p→q, 0..1 */
  t: number;
  /** Parameter along the wall segment a→b, 0..1 */
  u: number;
  point: Vec2;
}

/**
 * Proper intersection of segments p→q and a→b.
 * Returns null for parallel/colinear segments or when they do not cross.
 * Endpoint touches count (inclusive), which keeps rays that graze a vertex conservative.
 */
export function segmentIntersection(p: Vec2, q: Vec2, a: Vec2, b: Vec2): SegmentHit | null {
  const r = sub(q, p);
  const s = sub(b, a);
  const denom = cross(r, s);
  if (Math.abs(denom) < EPS) return null;
  const ap = sub(a, p);
  const t = cross(ap, s) / denom;
  const u = cross(ap, r) / denom;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  return { t, u, point: add(p, scale(r, t)) };
}

/**
 * Grazing angle θ between a ray and a wall surface, in degrees (0..90).
 * 90° = perpendicular (normal incidence), → 0° = shallow grazing.
 */
export function grazingAngleDeg(rayA: Vec2, rayB: Vec2, wallA: Vec2, wallB: Vec2): number {
  const r = sub(rayB, rayA);
  const w = sub(wallB, wallA);
  const lr = len(r);
  const lw = len(w);
  if (lr < EPS || lw < EPS) return 90;
  const s = Math.min(1, Math.abs(cross(r, w)) / (lr * lw));
  return rad2deg(Math.asin(s));
}

/** Even–odd point in polygon test. */
export function pointInPolygon(pt: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i];
    const pj = poly[j];
    if (pi.y > pt.y !== pj.y > pt.y) {
      const xCross = ((pj.x - pi.x) * (pt.y - pi.y)) / (pj.y - pi.y) + pi.x;
      if (pt.x < xCross) inside = !inside;
    }
  }
  return inside;
}

/**
 * Length of segment p→q lying inside polygon `poly` (same units as inputs).
 * Works for concave simple polygons: split the segment at every edge crossing and
 * test each sub-interval's midpoint.
 */
export function segmentLengthInPolygon(p: Vec2, q: Vec2, poly: Vec2[]): number {
  if (poly.length < 3) return 0;
  const ts: number[] = [0, 1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const hit = segmentIntersection(p, q, poly[j], poly[i]);
    if (hit) ts.push(Math.min(1, Math.max(0, hit.t)));
  }
  ts.sort((x, y) => x - y);
  const total = dist(p, q);
  let inside = 0;
  for (let k = 0; k < ts.length - 1; k++) {
    const t0 = ts[k];
    const t1 = ts[k + 1];
    if (t1 - t0 < EPS) continue;
    if (pointInPolygon(lerp(p, q, (t0 + t1) / 2), poly)) inside += (t1 - t0) * total;
  }
  return inside;
}

/** True if the segment touches the polygon at all (crosses or has an endpoint inside). */
export function segmentTouchesPolygon(p: Vec2, q: Vec2, poly: Vec2[]): boolean {
  if (pointInPolygon(p, poly) || pointInPolygon(q, poly)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (segmentIntersection(p, q, poly[j], poly[i])) return true;
  }
  return false;
}

/** Closest point on segment a→b to p and its parameter. */
export function closestPointOnSegment(p: Vec2, a: Vec2, b: Vec2): { point: Vec2; t: number; d: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 < EPS ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  const point = add(a, scale(ab, t));
  return { point, t, d: dist(p, point) };
}

/** Snap `p` (relative to `anchor`) so the segment angle is a multiple of `stepDeg` (e.g. 45°). */
export function snapAngle(anchor: Vec2, p: Vec2, stepDeg = 45): Vec2 {
  const v = sub(p, anchor);
  const l = len(v);
  if (l < EPS) return p;
  const ang = Math.atan2(v.y, v.x);
  const step = deg2rad(stepDeg);
  const snapped = Math.round(ang / step) * step;
  return { x: anchor.x + Math.cos(snapped) * l, y: anchor.y + Math.sin(snapped) * l };
}

/** Snap to the nearest candidate vertex within `radius`, else return null. */
export function snapToVertex(p: Vec2, vertices: Vec2[], radius: number): Vec2 | null {
  let best: Vec2 | null = null;
  let bestD = radius;
  for (const v of vertices) {
    const d = dist(p, v);
    if (d <= bestD) {
      bestD = d;
      best = v;
    }
  }
  return best ? { x: best.x, y: best.y } : null;
}

export function polygonArea(poly: Vec2[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += cross(poly[j], poly[i]);
  return Math.abs(a) / 2;
}

export function polygonCentroid(poly: Vec2[]): Vec2 {
  const n = poly.length || 1;
  return { x: poly.reduce((s, p) => s + p.x, 0) / n, y: poly.reduce((s, p) => s + p.y, 0) / n };
}
