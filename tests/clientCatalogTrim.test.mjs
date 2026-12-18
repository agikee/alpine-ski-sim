import { describe, expect, it } from 'vitest';
import importedRaw from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };
import mappedRaw from '../config/mapped-resorts.json' with { type: 'json' };
import { trimImportedResortsForClient, trimMappedResortsForClient } from '../scripts/client-catalog-trim.mjs';
import { DEFAULT_FORECAST_SCENARIOS } from '../src/sim/resorts/forecastScenarios.ts';
import { importedProfile } from '../src/sim/resorts/importedResorts.ts';

describe('clientCatalogTrim', () => {
  it('preserves all client-visible profile, status-page, depth-station, and directory semantics while trimming server-only fields', () => {
    const trimmed = trimImportedResortsForClient(importedRaw);
    expect(Object.keys(trimmed)).toEqual(Object.keys(importedRaw));

    for (const [id, raw] of Object.entries(importedRaw)) {
      const next = trimmed[id];
      expect(next.capability).toBe(raw.capability);
      expect(next.region).toEqual(raw.region);
      expect(next.pickerOrder).toBe(raw.pickerOrder);
      expect(next.officialStatusPageUrl).toBe(raw.officialStatusPageUrl);

      // Vail & status page URL parity
      const rawVail = raw.operations?.provider === 'vail' ? raw.operations.url : undefined;
      const nextVail = next.operations?.provider === 'vail' ? next.operations.url : undefined;
      expect(nextVail).toBe(rawVail);
      const rawStatus = raw.operations?.statusPageUrl ?? raw.officialStatusPageUrl ?? rawVail;
      const nextStatus = next.operations?.statusPageUrl ?? next.officialStatusPageUrl ?? nextVail;
      expect(nextStatus).toBe(rawStatus);

      // Playable profile + depthStation parity
      if (raw.profile) {
        expect(importedProfile(id, DEFAULT_FORECAST_SCENARIOS, trimmed))
          .toEqual(importedProfile(id, DEFAULT_FORECAST_SCENARIOS, importedRaw));
      }

      // Directory catalog parity (minus importer-only mapId / geoNamesId)
      if (raw.catalog) {
        expect(next.catalog).toBeDefined();
        expect('mapId' in next.catalog).toBe(false);
        expect('geoNamesId' in next.catalog).toBe(false);
        for (const key of ['id', 'name', 'place', 'country', 'passes', 'aliases', 'localName', 'lat', 'lon', 'region', 'subdivision', 'group']) {
          expect(next.catalog[key]).toEqual(raw.catalog[key]);
        }
      }
    }

    const beforeBytes = JSON.stringify(importedRaw).length;
    const afterBytes = JSON.stringify(trimmed).length;
    expect(beforeBytes - afterBytes).toBeGreaterThan(20_000);
  });

  it('preserves mapped area keys, timeZones, groups, links, and unmapped guides while stripping importer-only areaIds', () => {
    const trimmed = trimMappedResortsForClient(mappedRaw);
    expect(Object.keys(trimmed.areas)).toEqual(Object.keys(mappedRaw.areas));
    for (const [id, area] of Object.entries(mappedRaw.areas)) {
      expect(trimmed.areas[id]).toEqual({ timeZone: area.timeZone });
      expect('areaIds' in trimmed.areas[id]).toBe(false);
    }
    expect(trimmed.groups).toEqual(mappedRaw.groups);
    expect(trimmed.links).toEqual(mappedRaw.links);
    expect(trimmed.unmapped).toEqual(mappedRaw.unmapped);
    expect('snapshot' in trimmed).toBe(false);

    const beforeBytes = JSON.stringify(mappedRaw).length;
    const afterBytes = JSON.stringify(trimmed).length;
    expect(beforeBytes - afterBytes).toBeGreaterThan(15_000);
  });
});
