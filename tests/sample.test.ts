import { describe, expect, it } from 'vitest';
import { sampleWarehouse, sampleWarehouseTwoSectors } from '../src/lib/sample';
import { builtInProfiles } from '../src/lib/defaults';
import { evaluateProject } from '../src/lib/analysis';

describe('sample warehouse preset', () => {
  it('evaluates and contains weak nodes for diagnostics to act on', () => {
    const ev = evaluateProject(sampleWarehouse(), builtInProfiles());
    expect(ev.errors).toEqual([]);
    expect(ev.nodes.length).toBe(10);

    expect(ev.nodes.some((n) => n.status !== 'ok')).toBe(true);
    expect(ev.nodes.filter((n) => n.status !== 'ok').every((n) => n.suggestions.length > 0)).toBe(true);
  });
  it('two-sector variant evaluates with two gateways', () => {
    const ev = evaluateProject(sampleWarehouseTwoSectors(), builtInProfiles());

    expect(ev.gatewayEps.length).toBe(2);
  });
});
