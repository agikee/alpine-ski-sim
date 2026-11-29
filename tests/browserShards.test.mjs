import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { runnerTimeout } from './runnerTimeout.ts';

const playwright = createRequire(import.meta.url).resolve('@playwright/test/cli');
const execute = promisify(execFile);

async function listTests(extraArgs = []) {
  const { stdout } = await execute(process.execPath, [playwright, 'test', '--fully-parallel', '--list',
    '--reporter=json,./scripts/interleave-browser-shards.mjs', ...extraArgs]);
  const report = JSON.parse(stdout);
  expect(report.errors).toEqual([]);
  function testIds(suite) {
    const ids = suite.specs.flatMap(spec => spec.tests.map(test => spec.id + '/' + test.projectId));
    return ids.concat((suite.suites ?? []).flatMap(testIds));
  }
  return report.suites.flatMap(testIds);
}

it('assigns every browser scenario to exactly one CI shard', async () => {
  const all = await listTests();
  const assigned = [];
  for (let shard = 1; shard <= 4; shard++) {
    const tests = await listTests(['--shard=' + shard + '/4']);
    expect(tests.length).toBeGreaterThan(0);
    assigned.push(...tests);
  }
  expect(assigned.sort()).toEqual(all.sort());
}, runnerTimeout(15_000, 60_000));
