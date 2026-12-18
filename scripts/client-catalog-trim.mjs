import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CLIENT_DEPTH_PROVIDERS = new Set(['SNOTEL', 'BC Snow Survey', 'CDEC']);

export function trimImportedResortsForClient(records) {
  const out = {};
  for (const [id, record] of Object.entries(records)) {
    const next = { capability: record.capability };
    if (record.region) next.region = record.region;
    if (record.pickerOrder !== undefined) next.pickerOrder = record.pickerOrder;
    if (record.officialStatusPageUrl) next.officialStatusPageUrl = record.officialStatusPageUrl;
    if (record.profile) next.profile = record.profile;

    if (record.catalog) {
      const { mapId: _mapId, geoNamesId: _geoNamesId, ...catalog } = record.catalog;
      next.catalog = catalog;
    }

    if (record.station?.depth && CLIENT_DEPTH_PROVIDERS.has(record.station.provider)) {
      const { provider, id: stationId, name, elevationM } = record.station;
      next.station = { provider, id: stationId, name, elevationM, depth: true };
    }

    if (record.operations) {
      const ops = {};
      if (record.operations.provider === 'vail') {
        ops.provider = 'vail';
        ops.url = record.operations.url;
      }
      if (record.operations.statusPageUrl) {
        ops.statusPageUrl = record.operations.statusPageUrl;
      }
      if (Object.keys(ops).length > 0) next.operations = ops;
    }

    out[id] = next;
  }
  return out;
}

export function trimMappedResortsForClient(coverage) {
  const areas = {};
  for (const [id, area] of Object.entries(coverage.areas ?? {})) {
    areas[id] = { timeZone: area.timeZone };
  }
  return {
    areas,
    groups: coverage.groups,
    links: coverage.links,
    unmapped: coverage.unmapped,
  };
}

/**
 * Strips server/importer-only metadata from large catalog JSONs in browser builds
 * while leaving on-disk JSON files, Node server scripts, and Vitest untouched.
 */
export function clientCatalogTrim() {
  let importedPath;
  let mappedPath;
  return {
    name: 'client-catalog-trim',
    apply: 'build',
    enforce: 'pre',
    configResolved(config) {
      importedPath = resolve(config.root, 'src/sim/resorts/generated/imported-resorts.json');
      mappedPath = resolve(config.root, 'config/mapped-resorts.json');
    },
    load(id) {
      const cleanId = id.split('?')[0];
      if (cleanId === importedPath) {
        this.addWatchFile(importedPath);
        const raw = JSON.parse(readFileSync(importedPath, 'utf8'));
        return JSON.stringify(trimImportedResortsForClient(raw));
      }
      if (cleanId === mappedPath) {
        this.addWatchFile(mappedPath);
        const raw = JSON.parse(readFileSync(mappedPath, 'utf8'));
        return JSON.stringify(trimMappedResortsForClient(raw));
      }
      return null;
    },
  };
}
