import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { stationForecastSamples, scoringStation } from '../server/engine-validation.mjs';

const { values: { editions } } = parseArgs({ options: { editions: { type: 'string' } } });
const result = { resorts: [], iterations: 5 };
const median = samples => samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)];
const instant = new Date('2026-11-27T15:00:00Z');
for (const resort of RESORT_LIST) {
  const sector = await loadResortSectorTerrain(resort.id);
  const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
  const times = {}, checks = {};
  function measure(name, run) {
    const values = [];
    run();
    for (let i = 0; i < result.iterations; i++) {
      const start = performance.now();
      checks[name] = run();
      values.push(performance.now() - start);
    }
    times[name] = median(values);
  }
  measure('clock1000', () => {
    let sum = 0;
    for (let i = 0; i < 1000; i++) sum += resortClock(resort.regionId, instant).hour;
    return sum;
  });
  measure('routeChoices10000', () => {
    let sum = 0;
    for (let i = 0; i < 10000; i++) sum += sector.pickTrailForArchetype(i % 2 ? 'beginner' : 'mogulist', (i % 997) / 997);
    return sum;
  });
  measure('trailPositions10000', () => {
    let sum = 0;
    for (let i = 0; i < 10000; i++) sum += sector.samplePointAtProgress(i % sector.compiledTrails.length, (i % 997) / 997).z;
    return sum;
  });
  measure('scrubEightTimes', () => {
    let sum = 0;
    for (const hour of [8, 12.25, 15.5, 9.5, 14, 11, 16, 8]) sum += engine.solveAtHour(hour).baseDepthCm;
    return sum;
  });
  const sim = new SkierSimulation();
  sim.setSkierCount(64);
  sim.setResortWithSector(resort, sector);
  measure('riderFrames60', () => {
    for (let frame = 0; frame < 60; frame++) sim.step(1 / 60);
    return sim.agents.reduce((sum, rider) => sum + rider.x + rider.z, 0);
  });
  if (editions && scoringStation(resort)) {
    const feed = JSON.parse(await readFile(join(editions, resort.id + '.json')));
    delete feed.publication; // Measure the same freshly solved day on each implementation.
    engine.setLiveFeed(feed, 8);
    measure('stationDay', () => stationForecastSamples(resort, engine, feed, { hour: 7 })
      .reduce((sum, row) => sum + row.value, 0));
  }
  result.resorts.push({ resort: resort.id, times, checks });
}
const workloads = new Set(result.resorts.flatMap(row => Object.keys(row.times)));
result.medianResortMs = Object.fromEntries([...workloads].map(key =>
  [key, median(result.resorts.map(r => r.times[key]).filter(Number.isFinite))]));
console.log(JSON.stringify(result, null, 2));
