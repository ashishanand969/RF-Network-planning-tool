/**
 * Plan sharing without a backend.
 *  - Share link: project JSON → deflate-raw (CompressionStream) → base64url in the URL *hash*.
 *    The hash never leaves the browser (it is not sent to the server hosting the app).
 *  - Standalone file: the single-file build of the app with the project embedded as
 *    `window.__SHARED_PLAN__`, so a teammate can open it offline by double-clicking.
 */
import type { Project } from './types';

const FORMAT = 1;
export const HASH_KEY = 'plan=';

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const res = new Response(new Blob([data as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

export async function encodePlan(project: Project): Promise<string> {
  const json = JSON.stringify({ v: FORMAT, project });
  const packed = await pipe(new TextEncoder().encode(json), new CompressionStream('deflate-raw'));
  return toBase64Url(packed);
}

export function isProject(p: unknown): p is Project {
  if (!p || typeof p !== 'object') return false;
  const o = p as Record<string, unknown>;
  return Array.isArray(o.walls) && Array.isArray(o.devices) && Array.isArray(o.zones) && typeof o.phy === 'object' && typeof o.propagation === 'object' && typeof o.regulatory === 'object';
}

export async function decodePlan(encoded: string): Promise<Project> {
  let json: string;
  try {
    json = new TextDecoder().decode(await pipe(fromBase64Url(encoded.trim()), new DecompressionStream('deflate-raw')));
  } catch {
    throw new Error('Share link is corrupted or truncated.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('Share link does not contain a valid plan.');
  }
  const wrap = parsed as { v?: number; project?: unknown };
  if (wrap.v !== FORMAT) throw new Error(`Unsupported share format v${String(wrap.v)}.`);
  if (!isProject(wrap.project)) throw new Error('Share link does not contain a planner project.');
  return wrap.project;
}

export function shareUrl(base: string, encoded: string): string {
  return `${base.split('#')[0]}#${HASH_KEY}${encoded}`;
}

/** Extract the encoded plan from a URL hash, if any. */
export function planFromHash(hash: string): string | null {
  const h = hash.replace(/^#/, '');
  return h.startsWith(HASH_KEY) ? h.slice(HASH_KEY.length) : null;
}

/** Embed a project into the single-file app HTML (script-safe JSON). */
export function embedPlanInHtml(appHtml: string, project: Project): string {
  const LS = String.fromCharCode(0x2028);
  const PS = String.fromCharCode(0x2029);
  const safe = JSON.stringify({ v: FORMAT, project }).replace(/</g, '\\u003c').split(LS).join('\\u2028').split(PS).join('\\u2029');
  const tag = `<script>window.__SHARED_PLAN__=${safe};</script>`;
  // Only look before the inlined app bundle: the bundle's own source contains this marker text,
  // and matching inside it would cut the bundle (and its closing tag) out of the page.
  const bundleAt = appHtml.search(/<script[^>]*type="module"/i);
  const prefixEnd = bundleAt >= 0 ? bundleAt : appHtml.length;
  const prefix = appHtml.slice(0, prefixEnd).replace(/<script>window\.__SHARED_PLAN__=[\s\S]*?<\/script>/, '');
  const cleaned = prefix + appHtml.slice(prefixEnd);
  // Insert near the top of <head>. Searching for '</head>' would be wrong: the
  // inlined app bundle itself contains that text. A classic inline script here runs before the
  // deferred module bundle. Index-based splicing avoids String.replace `$` patterns in the data.
  // Prefer right after <meta charset>, which must stay within the first 1024 bytes.
  const m = /<meta[^>]+charset[^>]*>/i.exec(cleaned) ?? /<head[^>]*>/i.exec(cleaned);
  if (!m) return tag + cleaned;
  const at = m.index + m[0].length;
  return cleaned.slice(0, at) + tag + cleaned.slice(at);
}

/** True when the running page is the self-contained build (no external module scripts). */
export function isSingleFileHtml(html: string): boolean {
  return !/<script[^>]+type="module"[^>]+src=/.test(html) && /<script[^>]*type="module"[^>]*>[\s\S]{1000,}<\/script>/.test(html);
}

export function embeddedPlan(): Project | null {
  const w = globalThis as unknown as { __SHARED_PLAN__?: { v?: number; project?: unknown } };
  const e = w.__SHARED_PLAN__;
  return e && e.v === FORMAT && isProject(e.project) ? e.project : null;
}
