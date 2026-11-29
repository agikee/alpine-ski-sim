// Used by event-driven CI. The working tree comparison is also useful locally
// for newly generated map packages that have not been committed yet.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';

const base = process.argv[2];
const diff = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);
const changed = base && !/^0+$/.test(base)
  ? diff('diff', '--name-only', '-z', base, 'HEAD')
  : base ? Object.keys(SIMULATOR_REGISTRY).map(id => 'public/resort-networks/' + id + '.json')
    : [...diff('diff', '--name-only', '-z', 'HEAD'), ...diff('ls-files', '--others', '--exclude-standard', '-z')];
const ids = new Set();
for (const path of changed) {
  const match = /^public\/resort-networks\/(?:terrain\/)?([^/]+)\.json$/.exec(path);
  if (!match) continue;
  const id = match[1];
  if (Object.hasOwn(SIMULATOR_REGISTRY, id)) ids.add(id);
  else if (existsSync(path)) throw Error('Map has no playable registry entry: ' + id);
}
if (ids.size) {
  const run = spawnSync(process.execPath, [...process.execArgv, 'scripts/validate-resort-laps.mjs', '--declared', ...ids],
    { stdio: 'inherit' });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} else console.log('No changed playable map packages.');
