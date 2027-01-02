import { expect, it } from 'vitest';
import { buildDayPlan, explainDayPlan, planTiming, TRAIL_LEVELS } from '../src/sim/dayPlan.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';

it.each(RESORT_LIST)('plans the full modeled day at $name with the resort forecast and difficulty ceiling', (resort) => {
  const sector = getResortSectorTerrain(resort.id);
  const engine = new MountainConditionsEngine(resort, sector);
  const snapshot = engine.setScenario('bluebird_corn');
  expect(snapshot.hourly).toHaveLength(9);
  for (const hour of snapshot.hourly) expect(hour.trailSnow).toHaveLength(sector.trailSummaries.length);
  const plan = buildDayPlan(snapshot, sector, 'frontside_carver', 'intermediate');
  expect(plan[0].start).toBe(8);
  expect(plan.at(-1)?.end).toBe(16);
  for (const [index, leg] of plan.entries()) {
    if (index) expect(leg.start).toBe(plan[index - 1].end);
    expect(leg.end).toBeGreaterThan(leg.start);
    const trail = leg.trail!;
    expect(trail).toBe(sector.trailSummaries[trail.trailIdx]);
    expect(TRAIL_LEVELS.indexOf(trail.difficulty)).toBeLessThanOrEqual(1);
    expect(leg.surface).toBeTruthy();
    expect(leg.reason).toBeTruthy();
  }
  expect(engine.snapshot).toBe(snapshot);
});

it('replans around lift holds, unavailable trails and changes in the hourly trail surfaces', () => {
  const resort = RESORT_LIST.find((r) => r.id === 'kirkwood-tahoe')!;
  const sector = getResortSectorTerrain(resort.id);
  const engine = new MountainConditionsEngine(resort, sector);
  const snapshot = engine.setScenario('bluebird_corn');
  expect(buildDayPlan(snapshot, sector, 'family_beginner', 'easy')).toEqual([
    { start: 8, end: 16, pause: 'difficulty' },
  ]);
  const [first, second] = sector.trailSummaries.filter((t) => t.difficulty === 'intermediate');
  const hourly = snapshot.hourly.map((point) => ({
    ...point,
    summitWindKmh: point.hour === 10 ? 90 : 15,
    windGustKmh: point.hour === 10 ? 100 : 20,
    trailSnow: point.trailSnow!.map((snow, i) => {
      const fresh = i === (point.hour < 10 ? first : second).trailIdx;
      return { ...snow, powder: fresh ? 1 : 0, ice: fresh ? 0 : 1, surface: fresh ? 'Fresh Powder' as const : 'Blue Ice' as const };
    }),
  }));
  const plan = buildDayPlan({ ...snapshot, hourly }, sector, 'powder_freeride', 'intermediate');
  expect(plan[0].trail).toBe(first);
  expect(plan[1]).toMatchObject({ start: 10, end: 11, pause: 'lift', reason: expect.stringContaining('wind') });
  expect(plan[2]).toMatchObject({ start: 11, trail: second, surface: 'Fresh Powder' });
  const partial = buildDayPlan({ ...snapshot, hourly }, sector, 'powder_freeride', 'intermediate', 11.5);
  expect(partial[0]).toMatchObject({ start: 11.5, end: 12, trail: second });
  expect(buildDayPlan(snapshot, sector, 'frontside_carver', 'intermediate', 16)).toEqual([]);
  const bare = snapshot.hourly.map((point) => ({
    ...point, trailSnow: point.trailSnow!.map((snow) => ({ ...snow, minDepthCm: 0 })),
  }));
  expect(buildDayPlan({ ...snapshot, hourly: bare }, sector, 'frontside_carver', 'expert')).toEqual([
    { start: 8, end: 16, pause: 'cover' },
  ]);
});


it('explains the same forecast differently for powder and carving, and identifies a real tie or a variety choice', () => {
  const resort = RESORT_LIST.find((r) => r.id === 'kirkwood-tahoe')!;
  const sector = getResortSectorTerrain(resort.id);
  const snapshot = new MountainConditionsEngine(resort, sector).setScenario('bluebird_corn');
  const [a, b] = sector.trailSummaries.filter((trail) => trail.difficulty === 'intermediate');
  const withSnow = (powderA: number, cordB: number) => ({
    ...snapshot,
    hourly: snapshot.hourly.map((point) => ({
      ...point, summitWindKmh: 0, windGustKmh: 0, patrolDelayActive: false,
      trailSnow: point.trailSnow!.map((snow, index) => ({
        ...snow, minDepthCm: index === a.trailIdx || index === b.trailIdx ? 100 : 0,
        ice: 0, wetness: 0, mogulM: 0, groomed: true,
        powder: index === a.trailIdx ? powderA : 0, corduroy: index === b.trailIdx ? cordB : 0,
      })),
    })),
  });
  const contrasting = withSnow(0.8, 0.8);
  const powder = buildDayPlan(contrasting, sector, 'powder_freeride', 'intermediate', 14);
  expect(powder[0]).toMatchObject({ trail: a, reason: expect.stringContaining('More powder') });
  expect(powder[0].reason).toContain(b.name);
  const carving = buildDayPlan(contrasting, sector, 'frontside_carver', 'intermediate', 14);
  expect(carving[0]).toMatchObject({ trail: b, reason: expect.stringContaining('More corduroy') });
  expect(carving[0].reason).toContain(a.name);
  expect(explainDayPlan(carving, 'frontside_carver', 'intermediate')).toContain('For carving');
  const tied = buildDayPlan(withSnow(0, 0), sector, 'frontside_carver', 'intermediate', 14);
  expect(tied[0].reason).toContain('equally well');
  const varied = buildDayPlan(withSnow(0, 0.05), sector, 'frontside_carver', 'intermediate');
  expect(varied.find((leg) => leg.trail === a)?.reason).toContain(`back-to-back laps on ${b.name}`);
  const oneRun = { ...contrasting, hourly: contrasting.hourly.map((point) => ({
    ...point, trailSnow: point.trailSnow.map((snow, index) => ({ ...snow, minDepthCm: index === a.trailIdx ? 75 : 0 })),
  })) };
  expect(buildDayPlan(oneRun, sector, 'frontside_carver', 'intermediate', 14)[0].reason).toContain('only run');
});

it('counts full downhill lap length (including feeder/return connectors) toward estimated skiing minutes', () => {
  const resort = RESORT_LIST.find((r) => r.id === 'heavenly-tahoe')!;
  const sector = getResortSectorTerrain(resort.id);
  const snapshot = new MountainConditionsEngine(resort, sector).setScenario('bluebird_corn');
  const timing = planTiming(sector, 30, 'easy');
  const plan = buildDayPlan(snapshot, sector, 'family_beginner', 'easy', 8, undefined, timing);
  const maggies = plan.find((leg) => leg.trail?.name === "Maggie's");
  expect(maggies?.timing).toBeDefined();
  // Maggie's is a 1.8 km full lift-to-lift lap in a 2-hour block; downhill skiing share must be realistic (>40 min), not ~7 min.
  expect(maggies!.timing!.ridingMinutes).toBeGreaterThan(40);
});
