import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';

it('scores independent station observations and matches opted-in trail reports by local time', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'alpine-validation-'));
  try {
    const observations = join(directory, 'reports.json');
    const datasetPath = join(directory, 'validation-dataset.json');
    const output = join(directory, 'validation.json');
    const dataset = JSON.parse(gunzipSync(await readFile('tests/fixtures/heavenlyConditionsValidation.json.gz')).toString('utf8'));
    expect(dataset.days).toHaveLength(756);
    expect(new Set(dataset.days.map((day: { season: string }) => day.season)).size).toBe(5);
    const dates = ['2024-04-12', '2025-04-10', '2026-02-01'];
    dataset.days = dataset.days.filter((day: { date: string }) => dates.includes(day.date));
    await writeFile(datasetPath, JSON.stringify(dataset));
    const report = {
      resortId: 'heavenly-tahoe',
      trail: 'Ridge Run',
      observedAt: '2025-04-10T12:15:00-07:00',
      progress: 0.5,
      surface: 'soft',
      source: 'synthetic-test',
    };
    await writeFile(observations, JSON.stringify([report, { ...report, trail: 'Outside this sector' }]));
    execFileSync(process.execPath, [
      'scripts/validate-conditions.mjs', '--dataset', datasetPath, '--trail-observations', observations, '--output', output,
    ]);
    const result = JSON.parse(await readFile(output, 'utf8'));
    expect(result.station.id).toBe('518:CA:SNTL');
    expect(result.summary.find((row: { split: string; metric: string }) =>
      row.split === 'holdout' && row.metric === 'snowDepthCm')).toMatchObject({
      n: 8, days: 1, baseline: { n: 8 },
    });
    expect(result.rows).toContainEqual(expect.objectContaining({
      metric: 'snowDepthCm',
      localTime: '2024-04-12T09:00',
      utc: '2024-04-12T16:00:00.000Z',
      observed: 129.54, // 08:00 PST station reading in the original AWDB data.
      baseline: 132.08, // 07:00 PDT opening input, distinct from both verification and 08:00 observations.
      initialization: 'pre-opening station depth',
      location: expect.objectContaining({ comparison: 'Resort elevation proxy' }),
    }));
    expect(result.rows).toContainEqual(expect.objectContaining({
      metric: 'trailSurface', localTime: '2025-04-10T12:15', utc: '2025-04-10T19:15:00.000Z',
      source: 'synthetic-test', observed: 'soft', modelLabel: expect.any(String),
      location: { trail: 'Ridge Run', trailId: 'heavenly-tahoe-tr-0', progress: 0.5 },
    }));
    expect(result.unmatched).toEqual([expect.objectContaining({ row: 2, reason: 'Trail is outside the modeled sector' })]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
