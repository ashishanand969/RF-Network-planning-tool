import { describe, expect, it } from 'vitest';
import { decodePlan, embedPlanInHtml, encodePlan, isSingleFileHtml, planFromHash, shareUrl } from '../src/lib/share';
import { sampleWarehouse } from '../src/lib/sample';

describe('plan sharing', () => {
  it('round-trips a project through a compressed URL hash', async () => {
    const p = sampleWarehouse();
    const enc = await encodePlan(p);
    expect(enc).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(enc.length).toBeLessThan(JSON.stringify(p).length);
    const url = shareUrl('https://example.test/app/#old', enc);
    expect(url.startsWith('https://example.test/app/#plan=')).toBe(true);
    const back = await decodePlan(planFromHash(new URL(url).hash)!);
    expect(back).toEqual(p);
  });
  it('rejects corrupted links', async () => {
    await expect(decodePlan('not-a-plan')).rejects.toThrow();
    expect(planFromHash('#other=1')).toBeNull();
  });
  it('embeds script-safe JSON into the single-file HTML', () => {
    const p = sampleWarehouse();
    p.name = 'evil </script><script>alert(1)</script>';
    const html = embedPlanInHtml('<html><head><title>x</title></head><body></body></html>', p);
    expect(html.match(/<\/script>/g)!.length).toBe(1);
    expect(html).toContain('window.__SHARED_PLAN__=');
    // re-embedding replaces instead of duplicating
    expect(embedPlanInHtml(html, p).match(/__SHARED_PLAN__/g)!.length).toBe(1);
  });
  it('never injects inside the inlined bundle (which may contain "</head>" or "$&")', () => {
    const p = sampleWarehouse();
    p.name = 'cost $& and $1';
    const app = `<!doctype html><html><head><meta charset="UTF-8"><script type="module">const s='</head><head>';console.log(s)</script></head><body><div id="root"></div></body></html>`;
    const html = embedPlanInHtml(app, p);
    const tagAt = html.indexOf('<script>window.__SHARED_PLAN__=');
    expect(tagAt).toBeGreaterThan(html.indexOf('<meta charset="UTF-8">'));
    expect(html.indexOf('<meta charset="UTF-8">')).toBeLessThan(1024);
    expect(tagAt).toBeLessThan(html.indexOf('<script type="module">'));
    expect(html).toContain(`const s='</head><head>'`);
    expect(html).toContain('cost $& and $1');
  });
  it('leaves the bundle intact even when it contains the embed marker text', () => {
    const bundle = `<script type="module">const t=\`<script>window.__SHARED_PLAN__=\${x};<\\/script>\`;run()</script>`;
    const app = `<!doctype html><html><head><meta charset="UTF-8">${bundle}</head><body><div id="root"></div></body></html>`;
    const once = embedPlanInHtml(app, sampleWarehouse());
    const twice = embedPlanInHtml(once, sampleWarehouse());
    for (const h of [once, twice]) {
      expect(h).toContain(bundle);
      expect(h).toContain('<div id="root"></div>');
      expect(h.match(/<script>window\.__SHARED_PLAN__=\{/g)!.length).toBe(1);
    }
  });
  it('detects single-file builds', () => {
    expect(isSingleFileHtml('<script type="module" crossorigin src="/assets/index.js"></script>')).toBe(false);
    expect(isSingleFileHtml(`<script type="module">${'x'.repeat(2000)}</script>`)).toBe(true);
  });
});
