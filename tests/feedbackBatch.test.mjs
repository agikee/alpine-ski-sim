import { expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { evaluateFeedback, readFeedbackBatch, runClosedSkiDays } from '../server/feedback-maintenance.mjs';
import { getResortProfile, SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { feedbackBatchWindow } from '../server/feedback-batch-clock.mjs';

it.each([
  ['2026-11-28T08:14:59Z', '2026-11-26', '2026-11-28T08:15:00Z'],
  ['2026-11-28T08:15:00Z', '2026-11-27', '2026-11-29T08:15:00Z'],
  ['2026-03-08T08:15:00Z', '2026-03-07', '2026-03-09T07:15:00Z'],
  ['2026-11-01T07:15:00Z', '2026-10-31', '2026-11-02T08:15:00Z'],
])('uses Pacific calendar days for %s', (instant, throughSkiDate, next) => {
  expect(feedbackBatchWindow(new Date(instant))).toEqual({ throughSkiDate, nextAt: Date.parse(next) });
});

it('batches completed resort dates, preserves daily receipts, retries failures and catches up late reports', async () => {
  const db = openFeedbackStore(':memory:');
  const put = db.prepare('INSERT INTO reports VALUES (?,?,?,?,?,?)');
  const run = (at, options = {}) => evaluateFeedback(db, { persist: true, now: new Date(at), ...options });
  try {
    // The old half-hour evaluation is not a completed daily batch.
    db.prepare('INSERT INTO evaluation VALUES (1,?,?)').run('2026-11-27T23:00:00Z', '{"received":12}');
    expect(await readFeedbackBatch(db)).toBeNull();
    put.run('one','heavenly-tahoe','trail','2026-11-27',9,'soft');
    put.run('two','furano-jp','trail','2026-11-28',9,'firm');
    const first = JSON.parse((await run('2026-11-28T08:15:00Z')).report);
    expect(first).toMatchObject({ received: 1, batch: { newReports: 1, throughSkiDate: '2026-11-27' } });
    put.run('three','heavenly-tahoe','trail','2026-11-27',10,'firm');
    const missing = new URL('file:///nonexistent-ski-batch-model.json');
    const retry = await run('2026-11-29T08:14:59Z', { modelFile: missing });
    expect(retry.reused).toBe(true);
    expect(JSON.parse(retry.report)).toEqual(first);
    await expect(run('2026-11-29T08:15:00Z', { modelFile: missing })).rejects.toThrow();
    expect(await readFeedbackBatch(db)).toEqual(first);
    const next = JSON.parse((await run('2026-12-01T13:00:00Z')).report);
    expect(next).toMatchObject({ received: 3, batch: { newReports: 2, throughSkiDate: '2026-11-30' } });
    expect(db.prepare('SELECT id FROM evaluation ORDER BY id').all().map(row => row.id)).toEqual([1, 20261127, 20261130]);
    expect(await readFeedbackBatch(db, '2026-11-27')).toEqual(first);
    expect(await readFeedbackBatch(db, '2026-11-28')).toBeNull();
    await expect(readFeedbackBatch(db, '2026-11-31')).rejects.toThrow('ski date');
  } finally { db.close(); }
});

it('scores measured conditions without reports and catches up each missed close exactly once', async () => {
  const db = openFeedbackStore(':memory:');
  const id = 'heavenly-tahoe', resort = getResortProfile(id);
  const after = new Date('2026-12-01T08:15:00Z');
  try {
    await runClosedSkiDays(db, new Date('2026-11-28T08:15:00Z'));
    const issue = db.prepare('INSERT INTO station_forecasts VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    const obs = db.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)');
    for (const day of ['2026-11-28','2026-11-30','2026-12-01']) {
      issue.run(id,resort.snotelTriplet,day,10,'depthCm',day+'T16:00:00Z','v1',null,resort.snotelElevationM,30,20);
      obs.run(id,resort.snotelTriplet,day,10,'depthCm',day+'T18:00:00Z',28);
    }
    db.exec("CREATE TRIGGER interrupt_batch BEFORE INSERT ON evaluation WHEN NEW.id=20261129 BEGIN SELECT RAISE(ABORT,'interrupted'); END;");
    await expect(runClosedSkiDays(db,after)).rejects.toThrow('interrupted');
    expect((await readFeedbackBatch(db)).batch.throughSkiDate).toBe('2026-11-28');
    db.exec('DROP TRIGGER interrupt_batch');
    const batch = JSON.parse((await runClosedSkiDays(db,after)).report);
    expect(batch).toMatchObject({ received:0, eligible:false, closedDay:{ date:'2026-11-30',
      resortCount:Object.keys(SIMULATOR_REGISTRY).length, byResort:{ [id]:{
        station:{ depthCm:{ issued:1, matched:1, modelMae:2, weatherBaselineMae:8 } }, trail:{ matchedTrailHours:0 },
      } } } });
    const empty = (await readFeedbackBatch(db,'2026-11-29')).closedDay;
    expect(empty.byResort).toEqual({});
    expect(empty.withoutEvidence).toHaveLength(empty.resortCount);
    expect(await readFeedbackBatch(db,'2026-12-01')).toBeNull();
    expect((await runClosedSkiDays(db,after)).reused).toBe(true);
    expect((await readFeedbackBatch(db,'2026-11-28')).closedDay.byResort[id].station.depthCm.matched).toBe(1);
  } finally { db.close(); }
});

it('runs the learner on the Pacific deadline, retries a failed batch and keeps the station cadence independent', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-28T07:45:00Z'));
  vi.stubEnv('ALPINE_SCHEDULE', '1');
  const calls = [];
  let failNext = false;
  vi.doMock('node:child_process', () => ({
    spawn: (_node, args) => {
      calls.push(args[1] ?? 'publisher');
      const worker = new EventEmitter();
      worker.kill = () => {};
      const failed = args[1] === 'pipeline' && failNext;
      if (failed) failNext = false;
      Promise.resolve().then(() => worker.emit('close', failed ? 1 : 0));
      return worker;
    },
  }));
  let stop;
  const count = action => calls.filter(value => value === action).length;
  try {
    const { LOCAL_FORECAST_PUBLISHER_MINUTES, scheduleFeedbackMaintenance } = await import('../server/forecast-schedule.mjs');
    expect(LOCAL_FORECAST_PUBLISHER_MINUTES).toBe(60);
    stop = scheduleFeedbackMaintenance();
    expect(count('pipeline')).toBe(1); // Startup catch-up.
    expect(count('publisher')).toBe(1);
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1);
    expect(count('pipeline')).toBe(1);
    expect(count('publisher')).toBe(1);
    failNext = true;
    await vi.advanceTimersByTimeAsync(1); // 00:15 Pacific (30 min elapsed).
    expect(count('pipeline')).toBe(2);
    expect(count('publisher')).toBe(1);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(count('pipeline')).toBe(3);
    expect(count('publisher')).toBe(1);
    await vi.advanceTimersByTimeAsync(15 * 60_000); // 60 min elapsed.
    expect(count('publisher')).toBe(2);
    await vi.advanceTimersByTimeAsync(22 * 60 * 60_000 + 45 * 60_000);
    expect(count('pipeline')).toBe(3);
    expect(count('maintain')).toBeGreaterThan(40);
    await vi.advanceTimersByTimeAsync(45 * 60_000);
    expect(count('pipeline')).toBe(4); // Next 00:15.
  } finally {
    stop?.();
    vi.doUnmock('node:child_process');
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

it('scheduleFeedbackMaintenance chains publish-public-mapped after publish-forecasts completes', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-15T16:00:00Z'));
  vi.resetModules();
  vi.stubEnv('ALPINE_SCHEDULE', '1');
  vi.stubEnv('ALPINE_R2_OFFLOAD', '1');
  const spawned = [];
  const workersByScript = new Map();
  let mappedKills = 0;
  vi.doMock('node:child_process', () => ({
    spawn: (_node, args) => {
      const script = String(args[0]).split('/').pop();
      spawned.push(script);
      const worker = new EventEmitter();
      worker.kill = () => {
        if (script === 'publish-public-mapped.mjs') mappedKills += 1;
      };
      workersByScript.set(script, worker);
      if (script !== 'publish-forecasts.mjs' && script !== 'publish-public-mapped.mjs') {
        Promise.resolve().then(() => worker.emit('close', 0));
      }
      return worker;
    },
  }));
  let stop;
  try {
    const { scheduleFeedbackMaintenance } = await import('../server/forecast-schedule.mjs');
    stop = scheduleFeedbackMaintenance();
    // publish-forecasts starts immediately; publish-public-mapped must wait until it exits.
    expect(spawned.filter(s => s === 'publish-forecasts.mjs')).toHaveLength(1);
    expect(spawned.filter(s => s === 'publish-public-mapped.mjs')).toHaveLength(0);

    // Once publish-forecasts finishes, publish-public-mapped launches immediately.
    workersByScript.get('publish-forecasts.mjs').emit('close', 0);
    expect(spawned.filter(s => s === 'publish-public-mapped.mjs')).toHaveLength(1);
    workersByScript.get('publish-public-mapped.mjs').emit('close', 0);

    // Next hourly tick runs publish-forecasts first, then publish-public-mapped after close.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(spawned.filter(s => s === 'publish-forecasts.mjs')).toHaveLength(2);
    expect(spawned.filter(s => s === 'publish-public-mapped.mjs')).toHaveLength(1);
    workersByScript.get('publish-forecasts.mjs').emit('close', 0);
    expect(spawned.filter(s => s === 'publish-public-mapped.mjs')).toHaveLength(2);

    // Stopping kills an in-flight mapped publisher and prevents further chained launches.
    stop();
    expect(mappedKills).toBe(1);
    workersByScript.get('publish-forecasts.mjs').emit('close', 0);
    expect(spawned.filter(s => s === 'publish-public-mapped.mjs')).toHaveLength(2);
  } finally {
    stop?.();
    vi.doUnmock('node:child_process');
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
