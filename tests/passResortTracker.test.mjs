import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { renderPassTracker, trackerFile } from '../scripts/pass-resort-tracker.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const records = JSON.parse(await readFile(join(root, 'src/sim/resorts/generated/imported-resorts.json'), 'utf8'));

it('keeps the published tracker in sync with the catalog and import reports', async () => {
  expect(await renderPassTracker(root, records), 'Run pnpm resort:tracker to refresh the list').toBe(
    await readFile(join(root, trackerFile), 'utf8'));
});

it('retains missing pass destinations and scopes a playable area to its own entry', async () => {
  const [hakuba] = Object.values(records).filter(row => row.catalog?.group === 'Hakuba Valley');
  const changed = {
    [hakuba.catalog.id]: { ...hakuba, capability: 'playable' },
    'unreviewed-mountain': { capability: 'weather-only', catalog: { name: 'New Mountain', passes: ['Epic'] } },
  };
  const tracker = await renderPassTracker(root, changed);
  expect(tracker).toContain('| United States | Missouri | Hidden Valley | Missing |');
  expect(tracker).toContain('| United States | Pennsylvania | Hidden Valley | Missing |');
  expect(tracker).toContain('| Japan | — | Hakuba Valley | Playable areas |');
  expect(tracker).toContain('| Epic | Hakuba Valley | Playable | ' + hakuba.catalog.name + ' |');
  expect(tracker).toContain('Epic · New Mountain (`unreviewed-mountain`)');
});
