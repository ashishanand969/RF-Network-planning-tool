import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../state/store';
import type { Device, Vec2, Wall, Zone } from '../lib/types';
import { bearingDeg, closestPointOnSegment, dist, headingVector, pointInPolygon, polygonCentroid, snapAngle, snapToVertex, wrap360 } from '../lib/geometry';
import { compilePattern } from '../lib/antenna';
import { computeHeatmap, marginColor, redundancyColor, rssiColor, sfColor, type HeatmapGrid } from '../lib/heatmap';
import { endpointFromDevice } from '../lib/propagation';
import { profileFor } from '../lib/analysis';
import { defaultGatewayHeight, uid } from '../lib/defaults';
import { loadImage } from './imageTools';
import { residuals } from '../lib/measurements';

interface View {
  scale: number;
  ox: number;
  oy: number;
}

type Drag =
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'device'; id: string; off: Vec2 }
  | { kind: 'rotate'; id: string }
  | { kind: 'wallEnd'; id: string; end: 'a' | 'b' }
  | { kind: 'wallMove'; id: string; last: Vec2 }
  | { kind: 'zoneMove'; id: string; last: Vec2 }
  | { kind: 'zoneRect'; start: Vec2; cur: Vec2 }
  | { kind: 'scale'; start: Vec2; cur: Vec2 };

const STATUS_COLOR = { ok: '#22c55e', low: '#f59e0b', unreachable: '#ef4444' } as const;

export default function PlanCanvas() {
  const app = useApp();
  const { project, update, beginGesture, selection, setSelection, tool, setTool, layer, evaluation, profiles, cellM, dragging, setDragging, canvasRef, ghostGateways, activeFloor, showResiduals } = app;
  const onFloor = (f: number | undefined) => (f ?? 0) === activeFloor;
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<View>({ scale: 1, ox: 0, oy: 0 });
  const imgRef = useRef<HTMLImageElement | null>(null);
  const heatCanvas = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const polyRef = useRef<Vec2[]>([]); // in-progress wall chain / zone polygon
  const cursorRef = useRef<Vec2 | null>(null);
  const shiftRef = useRef(false);
  const spaceRef = useRef(false);
  const scaleLineRef = useRef<{ a: Vec2; b: Vec2 } | null>(null);
  const [hud, setHud] = useState('');
  const rafRef = useRef(0);
  const ppm = project.pixelsPerMeter ?? 20;

  // ---------------------------------------------------------------- heatmap
  const grid: HeatmapGrid | null = useMemo(() => {
    if (!evaluation || !project.image || layer === 'none' || !evaluation.gatewayEps.length) return null;
    const ref = profileFor(profiles, project.referenceNodeProfileId) ?? profiles.find((p) => p.role === 'node');
    if (!ref) return null;
    const refEp = endpointFromDevice(
      { id: 'ref', name: 'ref', role: 'node', pos: { x: 0, y: 0 }, heightM: project.referenceNodeHeightM, floor: activeFloor, headingDeg: 0, downtiltDeg: 0, profileId: ref.id },
      ref,
      ppm,
    );
    try {
      return computeHeatmap(
        evaluation.scene,
        evaluation.gatewayEps.map((g) => g.ep),
        refEp,
        project.phy,
        // Small plans get finer cells automatically (~100 across the long side, ≥ 0.25 m);
        // the user's cell size is an upper bound. Dragging halves the resolution for 60 fps.
        (() => {
          const widthM = project.image!.width / ppm;
          const heightM = project.image!.height / ppm;
          const eff = Math.max(0.25, Math.min(cellM, Math.max(widthM, heightM) / 100));
          return { widthM, heightM, cellM: dragging ? eff * 2 : eff, maxAxisCells: dragging ? 90 : 180 };
        })(),
      );
    } catch (e) {
      console.error(e);
      return null;
    }
  }, [evaluation, project.image, project.referenceNodeProfileId, project.referenceNodeHeightM, project.phy, layer, profiles, ppm, cellM, dragging, activeFloor]);

  // survey residuals (measured − predicted) for the canvas
  const surveyRes = useMemo(() => {
    const pts = project.measurements ?? [];
    if (!pts.length || !evaluation?.gatewayEps.length) return new Map<string, number>();
    try {
      return new Map(residuals(project, profiles, pts).map((r) => [r.id, r.error]));
    } catch {
      return new Map<string, number>();
    }
  }, [project, profiles, evaluation]);

  // per-floor layout images
  const floorImgs = useRef(new Map<number, HTMLImageElement>());
  useEffect(() => {
    let cancelled = false;
    for (const f of project.floors ?? []) {
      if (!f.image) continue;
      const cached = floorImgs.current.get(f.floor);
      if (cached && cached.src === f.image.src) continue;
      loadImage(f.image.src)
        .then((img) => {
          if (cancelled) return;
          floorImgs.current.set(f.floor, img);
          requestDraw();
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.floors]);

  useEffect(() => {
    if (!grid) {
      heatCanvas.current = null;
      return;
    }
    const c = heatCanvas.current ?? document.createElement('canvas');
    c.width = grid.cols;
    c.height = grid.rows;
    const ctx = c.getContext('2d')!;
    const im = ctx.createImageData(grid.cols, grid.rows);
    const fade = project.phy.fadeMarginDb;
    for (let i = 0; i < grid.cols * grid.rows; i++) {
      const col =
        layer === 'ulRssi'
          ? rssiColor(grid.ulRssi[i])
          : layer === 'dlRssi'
            ? rssiColor(grid.dlRssi[i])
            : layer === 'sf'
              ? sfColor(grid.sf[i])
              : layer === 'redundancy'
                ? redundancyColor(grid.redundancy[i], project.redundancyTarget)
                : marginColor(grid.margin[i], fade);
      im.data.set(col, i * 4);
    }
    ctx.putImageData(im, 0, 0);
    heatCanvas.current = c;
    requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grid, layer, project.phy.fadeMarginDb, project.redundancyTarget]);

  // ---------------------------------------------------------------- image + view
  // Auto-fit is pending until we have both a loaded image and a laid-out container.
  const needsFitRef = useRef(true);
  const fit = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap || !project.image || wrap.clientWidth < 10 || wrap.clientHeight < 10) return;
    needsFitRef.current = false;
    const s = Math.min(wrap.clientWidth / project.image.width, wrap.clientHeight / project.image.height) * 0.95;
    viewRef.current = { scale: s, ox: (wrap.clientWidth - project.image.width * s) / 2, oy: (wrap.clientHeight - project.image.height * s) / 2 };
    requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.image]);

  const fitRef = useRef(fit);
  fitRef.current = fit;

  useEffect(() => {
    if (!project.image) {
      imgRef.current = null;
      return;
    }
    let cancelled = false;
    needsFitRef.current = true;
    loadImage(project.image.src)
      .then((img) => {
        if (cancelled) return;
        imgRef.current = img;
        fit();
      })
      .catch(() => (imgRef.current = null));
    return () => {
      cancelled = true;
    };
  }, [project.image, fit]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => {
      const c = canvasRef.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1;
      c.width = wrap.clientWidth * dpr;
      c.height = wrap.clientHeight * dpr;
      c.style.width = `${wrap.clientWidth}px`;
      c.style.height = `${wrap.clientHeight}px`;
      if (needsFitRef.current && imgRef.current) fitRef.current();
      requestDraw();
    });
    ro.observe(wrap);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toWorld = (sx: number, sy: number): Vec2 => {
    const v = viewRef.current;
    return { x: (sx - v.ox) / v.scale, y: (sy - v.oy) / v.scale };
  };

  // ---------------------------------------------------------------- drawing
  const requestDraw = () => {
    cancelAnimationFrame(rafRef.current);
    // rAF is paused while the page is hidden; draw anyway so PNG export never captures a stale frame.
    if (document.hidden) setTimeout(draw, 0);
    else rafRef.current = requestAnimationFrame(draw);
  };
  useEffect(() => {
    requestDraw();
  });

  function draw() {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    const v = viewRef.current;
    const px = 1 / v.scale; // one screen pixel in world units
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.setTransform(dpr * v.scale, 0, 0, dpr * v.scale, dpr * v.ox, dpr * v.oy);
    const img = imgRef.current;
    const layerInfo = activeFloor !== 0 ? (project.floors ?? []).find((f) => f.floor === activeFloor) : undefined;
    const layerImg = layerInfo?.image ? floorImgs.current.get(activeFloor) : undefined;
    if (layerInfo && layerImg && layerInfo.image) {
      // base plan ghosted underneath helps alignment
      if (img && project.image) {
        ctx.globalAlpha = 0.18;
        ctx.drawImage(img, 0, 0, project.image.width, project.image.height);
        ctx.globalAlpha = 1;
      }
      ctx.drawImage(layerImg, layerInfo.offsetPx.x, layerInfo.offsetPx.y, layerInfo.image.width * layerInfo.scale, layerInfo.image.height * layerInfo.scale);
    } else if (img && project.image) {
      // floor 0, or an upper floor without its own image: show the base plan (dimmed for upper floors)
      if (activeFloor !== 0) ctx.globalAlpha = 0.35;
      ctx.drawImage(img, 0, 0, project.image.width, project.image.height);
      ctx.globalAlpha = 1;
    }

    // heatmap (bilinear smoothing by the browser)
    if (heatCanvas.current && grid && project.image) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.globalAlpha = 0.72;
      const w = grid.cols * grid.cellM * ppm;
      const h = grid.rows * grid.cellM * ppm;
      ctx.beginPath();
      ctx.rect(0, 0, project.image.width, project.image.height);
      ctx.clip();
      ctx.drawImage(heatCanvas.current, 0, 0, w, h);
      ctx.restore();
    }

    // other floors' walls, very faint, for alignment
    ctx.globalAlpha = 0.18;
    for (const w of project.walls) {
      if (onFloor(w.floor)) continue;
      ctx.beginPath();
      ctx.moveTo(w.a.x, w.a.y);
      ctx.lineTo(w.b.x, w.b.y);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2 * px;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // zones
    for (const z of project.zones) {
      if (!onFloor(z.floor)) continue;
      const t = project.zoneTypes.find((zt) => zt.id === z.typeId);
      const color = t?.color ?? '#94a3b8';
      const sel = selection?.kind === 'zone' && selection.id === z.id;
      ctx.beginPath();
      z.polygon.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.fillStyle = color + '2e';
      ctx.fill();
      ctx.setLineDash([6 * px, 4 * px]);
      ctx.lineWidth = (sel ? 2.5 : 1.5) * px;
      ctx.strokeStyle = sel ? '#fff' : color;
      ctx.stroke();
      ctx.setLineDash([]);
      const cpt = polygonCentroid(z.polygon);
      label(ctx, z.name, cpt.x, cpt.y, px, color);
    }

    // walls
    for (const w of project.walls) {
      if (!onFloor(w.floor)) continue;
      const m = project.materials.find((mm) => mm.id === w.materialId);
      const sel = selection?.kind === 'wall' && selection.id === w.id;
      ctx.beginPath();
      ctx.moveTo(w.a.x, w.a.y);
      ctx.lineTo(w.b.x, w.b.y);
      ctx.lineCap = 'round';
      if (w.draft) {
        ctx.setLineDash([5 * px, 4 * px]);
        ctx.strokeStyle = '#e879f9';
        ctx.lineWidth = 2.5 * px;
      } else {
        ctx.strokeStyle = sel ? '#ffffff' : (m?.color ?? '#888');
        ctx.lineWidth = (sel ? 5 : 3.5) * px;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      if (sel) for (const p of [w.a, w.b]) handle(ctx, p, px, '#38bdf8');
    }

    // optimizer ghost gateways
    for (const g of ghostGateways) {
      ctx.beginPath();
      ctx.arc(g.x, g.y, 14 * px, 0, Math.PI * 2);
      ctx.setLineDash([4 * px, 3 * px]);
      ctx.strokeStyle = '#a78bfa';
      ctx.lineWidth = 2 * px;
      ctx.stroke();
      ctx.setLineDash([]);
      label(ctx, 'proposed GW', g.x, g.y - 22 * px, px, '#a78bfa');
    }

    // ray inspection for the selected node (or nodes served by selected gateway)
    const selDev = selection?.kind === 'device' ? project.devices.find((d) => d.id === selection.id) : undefined;
    if (evaluation && selDev) {
      const results = selDev.role === 'node' ? evaluation.nodes.filter((r) => r.node.id === selDev.id) : evaluation.nodes.filter((r) => r.gatewayId === selDev.id);
      for (const r of results) {
        const gw = project.devices.find((d) => d.id === r.gatewayId);
        if (!gw || !r.link) continue;
        ctx.beginPath();
        ctx.moveTo(gw.pos.x, gw.pos.y);
        ctx.lineTo(r.node.pos.x, r.node.pos.y);
        ctx.strokeStyle = STATUS_COLOR[r.status];
        ctx.lineWidth = 2 * px;
        ctx.setLineDash(selDev.role === 'node' ? [] : [6 * px, 4 * px]);
        ctx.stroke();
        ctx.setLineDash([]);
        if (selDev.role === 'node') {
          for (const w of r.link.obstacles.walls) {
            const p = { x: w.point.x * ppm, y: w.point.y * ppm };
            ctx.beginPath();
            ctx.arc(p.x, p.y, 4 * px, 0, Math.PI * 2);
            ctx.fillStyle = '#fff';
            ctx.fill();
            label(ctx, `−${w.lossDb.toFixed(1)} dB${w.multiplier > 1.05 ? ` ×${w.multiplier.toFixed(1)}` : ''}`, p.x, p.y - 12 * px, px, '#fde68a');
          }
        }
      }
    }

    // survey points (active floor)
    for (const m of project.measurements ?? []) {
      if (m.floor !== activeFloor) continue;
      const col = rssiColor(m.rssiDbm, -140, -60, 255);
      ctx.beginPath();
      ctx.rect(m.pos.x - 4 * px, m.pos.y - 4 * px, 8 * px, 8 * px);
      ctx.fillStyle = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`;
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1 * px;
      ctx.stroke();
      const e = surveyRes.get(m.id);
      if (showResiduals && e !== undefined) label(ctx, `${e >= 0 ? '+' : ''}${e.toFixed(1)}`, m.pos.x, m.pos.y - 10 * px, px, Math.abs(e) > 6 ? '#fca5a5' : '#e2e8f0');
    }

    // devices (other floors dimmed)
    for (const d of project.devices) {
      ctx.globalAlpha = onFloor(d.floor) ? 1 : 0.35;
      drawDevice(ctx, d, px);
    }
    ctx.globalAlpha = 1;

    // in-progress geometry
    const cur = cursorRef.current;
    const poly = polyRef.current;
    if (poly.length && cur && (tool === 'wall' || tool === 'zonePoly')) {
      const snapped = snapPoint(cur, poly[poly.length - 1]);
      ctx.beginPath();
      poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.lineTo(snapped.x, snapped.y);
      ctx.strokeStyle = tool === 'wall' ? '#38bdf8' : '#fbbf24';
      ctx.lineWidth = 2 * px;
      ctx.setLineDash([4 * px, 3 * px]);
      ctx.stroke();
      ctx.setLineDash([]);
      handle(ctx, snapped, px, '#38bdf8');
      const lenM = dist(poly[poly.length - 1], snapped) / ppm;
      label(ctx, `${lenM.toFixed(2)} m`, snapped.x, snapped.y - 14 * px, px, '#e0f2fe');
    }
    const dr = dragRef.current;
    if (dr?.kind === 'zoneRect') {
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2 * px;
      ctx.strokeRect(dr.start.x, dr.start.y, dr.cur.x - dr.start.x, dr.cur.y - dr.start.y);
    }
    const sl = dr?.kind === 'scale' ? { a: dr.start, b: dr.cur } : scaleLineRef.current;
    if (sl) {
      ctx.beginPath();
      ctx.moveTo(sl.a.x, sl.a.y);
      ctx.lineTo(sl.b.x, sl.b.y);
      ctx.strokeStyle = '#f472b6';
      ctx.lineWidth = 3 * px;
      ctx.stroke();
      handle(ctx, sl.a, px, '#f472b6');
      handle(ctx, sl.b, px, '#f472b6');
      label(ctx, `${dist(sl.a, sl.b).toFixed(0)} px`, (sl.a.x + sl.b.x) / 2, (sl.a.y + sl.b.y) / 2 - 12 * px, px, '#fbcfe8');
    }

    // screen-space overlays: scale bar + legend (included in PNG export)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cw = c.width / dpr;
    const ch = c.height / dpr;
    if (project.pixelsPerMeter) {
      const target = 100 / (project.pixelsPerMeter * v.scale);
      const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((n) => n >= target) ?? 1000;
      const len = nice * project.pixelsPerMeter * v.scale;
      ctx.fillStyle = 'rgba(15,23,42,0.8)';
      ctx.fillRect(10, ch - 34, len + 60, 24);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(18, ch - 20, len, 3);
      ctx.font = '11px ui-sans-serif, system-ui';
      ctx.fillText(`${nice} m`, 24 + len, ch - 15);
    }
    if (grid && layer !== 'none') drawLegend(ctx, cw);
  }

  function drawLegend(ctx: CanvasRenderingContext2D, cw: number) {
    const fade = project.phy.fadeMarginDb;
    const items: Array<[string, string]> =
      layer === 'sf'
        ? [7, 8, 9, 10, 11, 12].map((s) => [`SF${s}`, rgba(sfColor(s))] as [string, string]).concat([['none', rgba(sfColor(0))]])
        : layer === 'margin'
          ? [[`≥ ${fade + 20} dB`, rgba(marginColor(fade + 20, fade))], [`${fade} dB (target)`, rgba(marginColor(fade, fade))], [`${(fade / 2).toFixed(0)} dB`, rgba(marginColor(fade / 2, fade))], ['< 0 dB (no link)', rgba(marginColor(-1, fade))]]
          : layer === 'redundancy'
            ? [['0 gateways', rgba(redundancyColor(0, project.redundancyTarget))], ['< target', rgba(redundancyColor(1, 2))], ['= target', rgba(redundancyColor(project.redundancyTarget, project.redundancyTarget))], ['> target', rgba(redundancyColor(9, 1))]]
            : [['−60 dBm', rgba(rssiColor(-60))], ['−90 dBm', rgba(rssiColor(-90))], ['−115 dBm', rgba(rssiColor(-115))], ['−140 dBm', rgba(rssiColor(-140))]];
    const title = { ulRssi: 'Uplink RSSI', dlRssi: 'Downlink RSSI', margin: `Link margin (min UL/DL) @ SF${project.phy.planningSf}`, sf: 'Achievable SF', redundancy: `Gateways ≥ ${fade} dB margin`, none: '' }[layer];
    const w = 190;
    const h = 22 + items.length * 16;
    ctx.fillStyle = 'rgba(15,23,42,0.85)';
    ctx.fillRect(cw - w - 10, 10, w, h);
    ctx.font = '600 11px ui-sans-serif, system-ui';
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(title, cw - w, 25);
    ctx.font = '11px ui-sans-serif, system-ui';
    items.forEach(([t, col], i) => {
      ctx.fillStyle = col;
      ctx.fillRect(cw - w, 33 + i * 16, 14, 11);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(t, cw - w + 20, 43 + i * 16);
    });
  }

  function drawDevice(ctx: CanvasRenderingContext2D, d: Device, px: number) {
    const prof = profileFor(profiles, d.profileId);
    const sel = selection?.kind === 'device' && selection.id === d.id;
    const isGw = d.role === 'gateway';
    // directional lobe (azimuth cut at the boresight elevation)
    if (prof) {
      const g = compilePattern(prof.pattern);
      const R = (isGw ? 42 : 22) * px;
      ctx.beginPath();
      for (let a = 0; a <= 360; a += 5) {
        const rel = g(a, 0) - prof.pattern.peakGainDbi;
        const r = R * Math.max(0.08, 1 + rel / 30);
        const v = headingVector(d.headingDeg + a);
        const x = d.pos.x + v.x * r;
        const y = d.pos.y + v.y * r;
        a ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = isGw ? 'rgba(56,189,248,0.14)' : 'rgba(167,139,250,0.12)';
      ctx.fill();
      ctx.strokeStyle = isGw ? 'rgba(56,189,248,0.6)' : 'rgba(167,139,250,0.5)';
      ctx.lineWidth = 1 * px;
      ctx.stroke();
      const hv = headingVector(d.headingDeg);
      ctx.beginPath();
      ctx.moveTo(d.pos.x, d.pos.y);
      ctx.lineTo(d.pos.x + hv.x * R, d.pos.y + hv.y * R);
      ctx.stroke();
    }
    const status = evaluation?.nodes.find((r) => r.node.id === d.id)?.status;
    ctx.lineWidth = (sel ? 3 : 1.5) * px;
    ctx.strokeStyle = sel ? '#ffffff' : '#0f172a';
    if (isGw) {
      const s = 10 * px;
      ctx.beginPath();
      ctx.moveTo(d.pos.x, d.pos.y - s * 1.2);
      ctx.lineTo(d.pos.x + s, d.pos.y + s * 0.8);
      ctx.lineTo(d.pos.x - s, d.pos.y + s * 0.8);
      ctx.closePath();
      ctx.fillStyle = '#0ea5e9';
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(d.pos.x, d.pos.y, 7 * px, 0, Math.PI * 2);
      ctx.fillStyle = status ? STATUS_COLOR[status] : '#a78bfa';
      ctx.fill();
      ctx.stroke();
    }
    label(ctx, d.name.split(' — ')[0] + (d.floor ? ` (F${d.floor})` : ''), d.pos.x, d.pos.y + (isGw ? 22 : 18) * px, px, isGw ? '#bae6fd' : '#e9d5ff');
    if (sel) {
      const hv = headingVector(d.headingDeg);
      const R = (isGw ? 56 : 34) * px;
      handle(ctx, { x: d.pos.x + hv.x * R, y: d.pos.y + hv.y * R }, px, '#fbbf24');
    }
  }

  // ---------------------------------------------------------------- hit testing & snapping
  const allVertices = (): Vec2[] => [...project.walls.filter((w) => onFloor(w.floor)).flatMap((w) => [w.a, w.b]), ...project.zones.filter((z) => onFloor(z.floor)).flatMap((z) => z.polygon)];

  function snapPoint(p: Vec2, anchor?: Vec2): Vec2 {
    const tol = 10 / viewRef.current.scale;
    const v = snapToVertex(p, allVertices(), tol);
    if (v) return v;
    if (anchor && !shiftRef.current) return snapAngle(anchor, p, 45);
    return p;
  }

  function rotateHandlePos(d: Device): Vec2 {
    const hv = headingVector(d.headingDeg);
    const R = (d.role === 'gateway' ? 56 : 34) / viewRef.current.scale;
    return { x: d.pos.x + hv.x * R, y: d.pos.y + hv.y * R };
  }

  function hitTest(p: Vec2): { kind: 'rotate' | 'device' | 'wallEnd' | 'wall' | 'zone'; id: string; end?: 'a' | 'b' } | null {
    const tol = 9 / viewRef.current.scale;
    if (selection?.kind === 'device') {
      const d = project.devices.find((x) => x.id === selection.id);
      if (d && dist(rotateHandlePos(d), p) < tol) return { kind: 'rotate', id: d.id };
    }
    for (let i = project.devices.length - 1; i >= 0; i--) {
      const d = project.devices[i];
      if (!onFloor(d.floor)) continue;
      if (dist(d.pos, p) < tol * 1.3) return { kind: 'device', id: d.id };
    }
    if (selection?.kind === 'wall') {
      const w = project.walls.find((x) => x.id === selection.id);
      if (w) {
        if (dist(w.a, p) < tol) return { kind: 'wallEnd', id: w.id, end: 'a' };
        if (dist(w.b, p) < tol) return { kind: 'wallEnd', id: w.id, end: 'b' };
      }
    }
    let best: { id: string; d: number } | null = null;
    for (const w of project.walls) {
      if (!onFloor(w.floor)) continue;
      const c = closestPointOnSegment(p, w.a, w.b);
      if (c.d < tol && (!best || c.d < best.d)) best = { id: w.id, d: c.d };
    }
    if (best) return { kind: 'wall', id: best.id };
    for (let i = project.zones.length - 1; i >= 0; i--) if (onFloor(project.zones[i].floor) && pointInPolygon(p, project.zones[i].polygon)) return { kind: 'zone', id: project.zones[i].id };
    return null;
  }

  // ---------------------------------------------------------------- actions
  const addWall = (a: Vec2, b: Vec2) => {
    if (dist(a, b) < 2) return;
    const w: Wall = { id: uid('w'), a, b, materialId: app.wallMaterial, floor: activeFloor };
    update((p) => ({ ...p, walls: [...p.walls, w] }));
  };
  const addZone = (poly: Vec2[]) => {
    const t = project.zoneTypes.find((z) => z.id === app.zoneType);
    const n = project.zones.filter((z) => z.typeId === app.zoneType).length + 1;
    const z: Zone = { id: uid('z'), name: `${t?.name ?? 'Zone'} ${n}`, typeId: app.zoneType, polygon: poly, floor: activeFloor };
    update((p) => ({ ...p, zones: [...p.zones, z] }));
    setSelection({ kind: 'zone', id: z.id });
  };
  const addDevice = (role: 'gateway' | 'node', pos: Vec2) => {
    const same = project.devices.filter((d) => d.role === role);
    const profileId = same[same.length - 1]?.profileId ?? (role === 'gateway' ? 'nrf-gw8-omni' : project.referenceNodeProfileId);
    const d: Device = {
      id: uid(role === 'gateway' ? 'gw' : 'n'),
      name: `${role === 'gateway' ? 'Gateway' : 'Node'} ${same.length + 1}`,
      role,
      pos: { x: Math.round(pos.x), y: Math.round(pos.y) },
      heightM: role === 'gateway' ? defaultGatewayHeight(project.environment) : 1.5,
      floor: activeFloor,
      headingDeg: 0,
      downtiltDeg: 0,
      profileId,
      sf: role === 'node' ? project.phy.planningSf : undefined,
    };
    update((p) => ({ ...p, devices: [...p.devices, d] }));
    setSelection({ kind: 'device', id: d.id });
  };
  const splitWall = (id: string, at: Vec2) => {
    const w = project.walls.find((x) => x.id === id);
    if (!w) return;
    const c = closestPointOnSegment(at, w.a, w.b);
    if (c.t < 0.02 || c.t > 0.98) return;
    update((p) => ({
      ...p,
      walls: p.walls.flatMap((x) => (x.id === id ? [{ ...x, b: c.point }, { ...x, id: uid('w'), a: c.point }] : [x])),
    }));
  };
  const deleteSelection = useCallback(() => {
    if (!selection) return;
    update((p) => ({
      ...p,
      devices: selection.kind === 'device' ? p.devices.filter((d) => d.id !== selection.id) : p.devices,
      walls: selection.kind === 'wall' ? p.walls.filter((d) => d.id !== selection.id) : p.walls,
      zones: selection.kind === 'zone' ? p.zones.filter((d) => d.id !== selection.id) : p.zones,
    }));
    setSelection(null);
  }, [selection, update, setSelection]);

  const finishPoly = () => {
    const pts = polyRef.current.filter((p, i, a) => i === 0 || dist(p, a[i - 1]) > 1);
    if (tool === 'zonePoly' && pts.length >= 3) addZone(pts);
    polyRef.current = [];
    requestDraw();
  };

  // ---------------------------------------------------------------- pointer events
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const p = toWorld(sx, sy);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (e.button === 1 || e.button === 2 || tool === 'pan' || spaceRef.current) {
      dragRef.current = { kind: 'pan', sx, sy, ox: viewRef.current.ox, oy: viewRef.current.oy };
      return;
    }
    if (!project.image) return;
    switch (tool) {
      case 'select': {
        const hit = hitTest(p);
        if (!hit) {
          setSelection(null);
          dragRef.current = { kind: 'pan', sx, sy, ox: viewRef.current.ox, oy: viewRef.current.oy };
          return;
        }
        if (hit.kind === 'rotate') {
          beginGesture();
          setDragging(true);
          dragRef.current = { kind: 'rotate', id: hit.id };
          return;
        }
        if (hit.kind === 'device') {
          const d = project.devices.find((x) => x.id === hit.id)!;
          setSelection({ kind: 'device', id: d.id });
          beginGesture();
          setDragging(true);
          dragRef.current = { kind: 'device', id: d.id, off: { x: p.x - d.pos.x, y: p.y - d.pos.y } };
          return;
        }
        if (hit.kind === 'wallEnd') {
          beginGesture();
          setDragging(true);
          dragRef.current = { kind: 'wallEnd', id: hit.id, end: hit.end! };
          return;
        }
        if (hit.kind === 'wall') {
          if (e.altKey) {
            splitWall(hit.id, p);
            return;
          }
          setSelection({ kind: 'wall', id: hit.id });
          beginGesture();
          setDragging(true);
          dragRef.current = { kind: 'wallMove', id: hit.id, last: p };
          return;
        }
        if (hit.kind === 'zone') {
          setSelection({ kind: 'zone', id: hit.id });
          beginGesture();
          setDragging(true);
          dragRef.current = { kind: 'zoneMove', id: hit.id, last: p };
        }
        return;
      }
      case 'wall': {
        const prev = polyRef.current[polyRef.current.length - 1];
        const q = snapPoint(p, prev);
        if (prev) addWall(prev, q);
        polyRef.current = [...polyRef.current, q];
        requestDraw();
        return;
      }
      case 'zonePoly': {
        const pts = polyRef.current;
        const q = snapPoint(p, pts[pts.length - 1]);
        if (pts.length >= 3 && dist(q, pts[0]) < 10 / viewRef.current.scale) {
          finishPoly();
          return;
        }
        polyRef.current = [...pts, q];
        requestDraw();
        return;
      }
      case 'zoneRect':
        dragRef.current = { kind: 'zoneRect', start: snapPoint(p), cur: p };
        return;
      case 'scale':
        dragRef.current = { kind: 'scale', start: snapPoint(p), cur: p };
        return;
      case 'gateway':
      case 'node':
        addDevice(tool, p);
        return;
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const p = toWorld(sx, sy);
    cursorRef.current = p;
    shiftRef.current = e.shiftKey;
    const dr = dragRef.current;
    if (dr) {
      switch (dr.kind) {
        case 'pan':
          viewRef.current = { ...viewRef.current, ox: dr.ox + (sx - dr.sx), oy: dr.oy + (sy - dr.sy) };
          break;
        case 'device':
          update((pr) => ({ ...pr, devices: pr.devices.map((d) => (d.id === dr.id ? { ...d, pos: { x: Math.round(p.x - dr.off.x), y: Math.round(p.y - dr.off.y) } } : d)) }), false);
          break;
        case 'rotate': {
          update(
            (pr) => ({
              ...pr,
              devices: pr.devices.map((d) => {
                if (d.id !== dr.id) return d;
                const b = bearingDeg(d.pos, p);
                return { ...d, headingDeg: wrap360(e.shiftKey ? Math.round(b / 15) * 15 : Math.round(b)) };
              }),
            }),
            false,
          );
          break;
        }
        case 'wallEnd': {
          update(
            (pr) => ({
              ...pr,
              walls: pr.walls.map((w) => {
                if (w.id !== dr.id) return w;
                const other = dr.end === 'a' ? w.b : w.a;
                const tol = 10 / viewRef.current.scale;
                const verts = pr.walls.filter((x) => x.id !== w.id).flatMap((x) => [x.a, x.b]);
                const q = snapToVertex(p, verts, tol) ?? (e.shiftKey ? p : snapAngle(other, p, 45));
                return dr.end === 'a' ? { ...w, a: q } : { ...w, b: q };
              }),
            }),
            false,
          );
          break;
        }
        case 'wallMove': {
          const dx = p.x - dr.last.x;
          const dy = p.y - dr.last.y;
          dr.last = p;
          update((pr) => ({ ...pr, walls: pr.walls.map((w) => (w.id === dr.id ? { ...w, a: { x: w.a.x + dx, y: w.a.y + dy }, b: { x: w.b.x + dx, y: w.b.y + dy } } : w)) }), false);
          break;
        }
        case 'zoneMove': {
          const dx = p.x - dr.last.x;
          const dy = p.y - dr.last.y;
          dr.last = p;
          update((pr) => ({ ...pr, zones: pr.zones.map((z) => (z.id === dr.id ? { ...z, polygon: z.polygon.map((q) => ({ x: q.x + dx, y: q.y + dy })) } : z)) }), false);
          break;
        }
        case 'zoneRect':
          dr.cur = p;
          break;
        case 'scale':
          dr.cur = e.shiftKey ? p : snapAngle(dr.start, snapPoint(p), 45);
          break;
      }
    }
    updateHud(p);
    requestDraw();
  };

  const onPointerUp = () => {
    const dr = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!dr) return;
    if (dr.kind === 'zoneRect') {
      const { start: a, cur: b } = dr;
      if (Math.abs(a.x - b.x) > 4 && Math.abs(a.y - b.y) > 4) {
        addZone([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]);
      }
    }
    if (dr.kind === 'scale') {
      const L = dist(dr.start, dr.cur);
      if (L > 5) {
        scaleLineRef.current = { a: dr.start, b: dr.cur };
        app.setScaleLinePx(L);
        app.setWizardOpen(true);
      }
    }
    requestDraw();
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const v = viewRef.current;
    const k = Math.exp(-e.deltaY * 0.0015);
    const ns = Math.max(0.05, Math.min(20, v.scale * k));
    viewRef.current = { scale: ns, ox: sx - ((sx - v.ox) * ns) / v.scale, oy: sy - ((sy - v.oy) * ns) / v.scale };
    requestDraw();
  };

  function updateHud(p: Vec2) {
    if (!project.image) return;
    const parts = [`x ${(p.x / ppm).toFixed(1)} m  y ${(p.y / ppm).toFixed(1)} m`];
    if (grid) {
      const c = Math.floor(p.x / ppm / grid.cellM);
      const r = Math.floor(p.y / ppm / grid.cellM);
      if (c >= 0 && r >= 0 && c < grid.cols && r < grid.rows) {
        const i = r * grid.cols + c;
        parts.push(`UL ${grid.ulRssi[i].toFixed(0)} dBm`, `DL ${grid.dlRssi[i].toFixed(0)} dBm`, `margin ${grid.margin[i].toFixed(1)} dB`, grid.sf[i] ? `SF${grid.sf[i]} ok` : 'no SF', `${grid.redundancy[i]} GW`);
      }
    }
    setHud(parts.join('  ·  '));
  }

  // ---------------------------------------------------------------- keyboard
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === ' ') spaceRef.current = true;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) app.redo();
        else app.undo();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') deleteSelection();
      if (e.key === 'Escape') {
        if (polyRef.current.length) finishPoly();
        else setTool('select');
        scaleLineRef.current = null;
      }
      if (e.key === 'Enter') finishPoly();
      if (e.key === 'f') fit();
      if (e.key === 'r' && selection?.kind === 'device') {
        update((p) => ({ ...p, devices: p.devices.map((d) => (d.id === selection.id ? { ...d, headingDeg: wrap360(d.headingDeg + (e.shiftKey ? -15 : 15)) } : d)) }));
      }
      const map: Record<string, typeof tool> = { v: 'select', w: 'wall', z: 'zoneRect', p: 'zonePoly', g: 'gateway', n: 'node', s: 'scale', h: 'pan' };
      if (!e.metaKey && !e.ctrlKey && map[e.key]) {
        finishPoly();
        setTool(map[e.key]);
      }
      requestDraw();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') spaceRef.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  });

  useEffect(() => {
    polyRef.current = [];
    if (tool !== 'scale') scaleLineRef.current = null;
  }, [tool]);

  const cursor = tool === 'select' ? 'default' : tool === 'pan' ? 'grab' : 'crosshair';
  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden bg-slate-950">
      <canvas
        ref={canvasRef}
        style={{ cursor, touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          cursorRef.current = null;
          requestDraw();
        }}
        onDoubleClick={() => finishPoly()}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-slate-900/85 px-2 py-1 font-mono text-[11px] text-slate-300">
        {hud || 'Scroll = zoom · drag empty space = pan · F = fit'}
        {grid && <span className="ml-2 text-slate-500">grid {grid.cols}×{grid.rows} @ {grid.cellM.toFixed(2)} m · {grid.computeMs.toFixed(0)} ms</span>}
      </div>
      <button type="button" onClick={fit} className="absolute bottom-2 right-2 rounded bg-slate-800 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700">
        Fit view
      </button>
    </div>
  );
}

function handle(ctx: CanvasRenderingContext2D, p: Vec2, px: number, color: string) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, 5 * px, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.5 * px;
  ctx.stroke();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, px: number, color: string) {
  ctx.save();
  ctx.font = `${11 * px}px ui-sans-serif, system-ui`;
  const w = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(15,23,42,0.78)';
  ctx.fillRect(x - w / 2 - 3 * px, y - 9 * px, w + 6 * px, 13 * px);
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.fillText(text, x, y + 1 * px);
  ctx.restore();
}

function rgba(c: [number, number, number, number]): string {
  return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${(c[3] / 255).toFixed(2)})`;
}
