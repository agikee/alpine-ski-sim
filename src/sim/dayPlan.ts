import { isPodLiftOnHold, type ResortSectorTerrain, type TrailSummary } from './ResortSectorTerrain.ts';
import { findBestHourForProfile, type MountainConditionsSnapshot } from './MountainConditionsEngine.ts';
import { resortClock } from './trailReports.ts';
import type { PerceivedSurface, RiderProfile, TrailDifficulty, TrailSnowForecast } from './types.ts';
import { fallbackPassengerRideSec } from './ChairliftSystem.ts';
import type { LiftTiming } from './liftTiming.ts';

import { closureAppliesToHour, currentOperations, forecastSource, goodSnowHour, operationAt, type OperationsObservation } from './forecastTrust.ts';
import { remainingTrailChanges } from './trailRouting.ts';

const REPEAT_COST = 0.6;
const MIN_PLAN_DEPTH_CM = 15;

export const TRAIL_LEVELS: TrailDifficulty[] = ['easy', 'intermediate', 'advanced', 'expert'];

export function profileTrailPreference(
  profile: RiderProfile, difficulty: TrailDifficulty, groomed: boolean, corduroy: number,
  ice: number, powder: number, slush: number, mogulM: number,
): number {
  switch (profile) {
    case 'frontside_carver': return (groomed ? 1.4 : -0.6) + corduroy * 1.2 - ice * 2.4;
    case 'powder_freeride': return powder * 3.2 + (groomed ? 0 : 0.9) - slush * 1.8;
    case 'mogul_expert': {
      const bumpFit = Math.exp(-Math.pow((mogulM * 100 - 26) / 14, 2));
      return bumpFit * 2.5 + (difficulty === 'expert' || difficulty === 'advanced' ? 1.2 : -1.5);
    }
    case 'family_beginner': return (difficulty === 'easy' ? 2.2 : difficulty === 'intermediate' ? 0.4 : -3.5) - mogulM * 6;
  }
}

export interface DayPlanLeg {
  start: number;
  end: number;
  trail?: TrailSummary;
  surface?: PerceivedSurface;
  pause?: 'lift' | 'difficulty' | 'forecast' | 'cover' | 'closed' | 'access';
  reason?: string;
  timing?: LapEstimate;
  fallback?: string;
}

export interface PlanTiming {
  liftSec: number;
  liftTimeSource?: LiftTiming['source'];
  typicalQueueSec?: number;
  liftIdx?: number;
  trailIds?: readonly number[];
  liftReturnVerified?: boolean;
}

interface LapEstimate {
  liftSec: number;
  queueSec?: number;
  descentSec: number;
  accessSec: number;
  ridingMinutes: number;
  namedShare: number;
}

function liftConnectedLoopTrails(sector: ResortSectorTerrain, liftIdx: number): number[] {
  if (liftIdx === 0 && !sector.spec.networkElevation) {
    return sector.liftExits[0].map(entry => entry.trailIdx);
  }
  const n = sector.compiledTrails.length;
  const exits = sector.liftExits[liftIdx] ?? [];
  const entries = sector.liftEntries[liftIdx] ?? [];
  if (!exits.length || !entries.length) return [];
  // Trace directed downhill reachability from this lift's summit exits across trail junctions,
  // then keep trails that can still return to this lift's base entries.
  const bestStart = new Float64Array(n).fill(Infinity);
  const queue: number[] = [];
  for (const exit of exits) {
    if (exit.progress01 < bestStart[exit.trailIdx]) {
      bestStart[exit.trailIdx] = exit.progress01;
      queue.push(exit.trailIdx);
    }
  }
  while (queue.length) {
    const u = queue.pop()!;
    for (const junction of sector.junctions) {
      const branch = junction.branches.find(item => item.trailIdx === u);
      if (!branch || branch.progress01 < bestStart[u] - 1e-5) continue;
      for (const exit of junction.exits) {
        if (exit.fromTrailIdx === u && exit.progress01 < bestStart[exit.trailIdx] - 1e-5) {
          bestStart[exit.trailIdx] = exit.progress01;
          queue.push(exit.trailIdx);
        }
      }
    }
  }
  const levels = sector.routesToOpenLifts(1 << liftIdx);
  const connected: number[] = [];
  for (let t = 0; t < n; t++) {
    if (Number.isFinite(bestStart[t]) && Number.isFinite(remainingTrailChanges(levels, t, bestStart[t]))) {
      connected.push(t);
    }
  }
  return connected;
}

export function planTiming(sector: ResortSectorTerrain, queueSeconds?: number, maximum?: TrailDifficulty): PlanTiming {
  const { worldUnitsPerMeter: scale } = sector.spec;
  const loops = sector.podLifts.map((_, index) => liftConnectedLoopTrails(sector, index));
  const maxRank = maximum !== undefined ? TRAIL_LEVELS.indexOf(maximum) : -1;
  let index = maxRank >= 0
    ? loops.findIndex(trails => trails.some(t => TRAIL_LEVELS.indexOf(sector.trailSummaries[t].difficulty) <= maxRank))
    : -1;
  if (index < 0) index = loops.findIndex(trails => trails.length > 0);
  const liftReturnVerified = index >= 0;
  const lift = sector.podLifts[index < 0 ? 0 : index];
  return {
    liftSec: lift.timing?.nominalRideSec ?? fallbackPassengerRideSec(scale),
    liftTimeSource: lift.timing?.source,
    typicalQueueSec: (index === 0 || !liftReturnVerified) && queueSeconds !== undefined && Number.isFinite(queueSeconds) && queueSeconds >= 0 ? queueSeconds : undefined,
    liftIdx: lift.index,
    trailIds: liftReturnVerified ? loops[index] : sector.trailSummaries.map(trail => trail.trailIdx),
    liftReturnVerified,
  };
}

function estimateLap(trail: TrailSummary, sector: ResortSectorTerrain, profile: RiderProfile,
  windowMinutes: number, assumptions: PlanTiming): LapEstimate {
  const speed = { family_beginner: 4.2, frontside_carver: 7, powder_freeride: 5.7, mogul_expert: 4.8 }[profile];
  const descentSec = Math.max(15, trail.lengthM / speed);
  const length = sector.compiledTrails[trail.trailIdx].totalLen / sector.spec.worldUnitsPerMeter;
  const connectorSpeed = Math.min(speed, 4.8);
  const accessSec = Math.max(0, length - trail.lengthM) / connectorSpeed;
  const skiSec = descentSec + accessSec;
  const cycleSec = assumptions.liftSec + (assumptions.typicalQueueSec ?? 0) + skiSec;
  return {
    liftSec: assumptions.liftSec,
    queueSec: assumptions.typicalQueueSec,
    descentSec,
    accessSec,
    ridingMinutes: windowMinutes * skiSec / cycleSec,
    namedShare: descentSec / cycleSec,
  };
}

interface Candidate {
  trail: TrailSummary;
  surface: PerceivedSurface;
  score: number;
  samples: TrailSnowForecast[];
  timing?: LapEstimate;
  planScore?: number;
}

function hourlyTrailScore(profile: RiderProfile, difficulty: TrailDifficulty, snow: TrailSnowForecast): number {
  return profileTrailPreference(profile, difficulty, snow.groomed, snow.corduroy, snow.ice, snow.powder,
    snow.wetness, snow.mogulM) - 2 * snow.ice - snow.wetness;
}

function scoreTrail(trail: TrailSummary, samples: TrailSnowForecast[], profile: RiderProfile): Candidate {
  const surfaces = new Map<PerceivedSurface, number>();
  let score = 0;
  for (const snow of samples) {
    surfaces.set(snow.surface, (surfaces.get(snow.surface) ?? 0) + 1);
    score += hourlyTrailScore(profile, trail.difficulty, snow);
  }
  const surface = [...surfaces].sort((a, b) => b[1] - a[1])[0][0];
  return { trail, score, surface, samples };
}

const scoringFactors = ['difficulty', 'groomed', 'corduroy', 'powder', 'ice', 'wetness', 'mogulM'] as const;
type ScoringFactor = typeof scoringFactors[number];

function explainFactor(factor: ScoringFactor, profile: RiderProfile, other: string): string {
  switch (factor) {
    case 'difficulty': return profile === 'family_beginner'
      ? `It has an easier trail rating than ${other}.`
      : `Its trail rating is a better match for your preference for advanced terrain than ${other}’s.`;
    case 'groomed': return profile === 'powder_freeride'
      ? `The model expects more ungroomed snow here than on ${other}.`
      : `The model expects more groomed snow here than on ${other}.`;
    case 'corduroy': return `More corduroy is forecast here than on ${other} during this window.`;
    case 'powder': return `More powder is forecast here than on ${other} during this window.`;
    case 'ice': return `Less ice is forecast here than on ${other} during this window.`;
    case 'wetness': return `Drier snow is forecast here than on ${other} during this window.`;
    case 'mogulM': return profile === 'family_beginner'
      ? `Smaller bumps are forecast here than on ${other}.`
      : `The forecast bumps are closer to the mogul profile’s preferred size here than on ${other}.`;
  }
}

function explainPick(chosen: Candidate, options: Candidate[], neighbors: (number | undefined)[], profile: RiderProfile): string {
  const repeats = (pick: Candidate) => neighbors.filter((id) => id === pick.trail.trailIdx).length;
  // Compare the strongest snow-only alternative with the chosen itinerary.
  const alternative = options.filter((pick) => pick !== chosen).reduce<Candidate | undefined>(
    (best, pick) => !best || pick.score > best.score ? pick : best, undefined);
  if (!alternative) return 'This is the only run that connects to the lift, fits your difficulty limit, and has forecast cover throughout this window.';
  const other = alternative.trail.name;
  if (chosen.score <= alternative.score + 1e-9 && repeats(chosen) < repeats(alternative)) {
    return `Choosing this run avoids back-to-back laps on ${other}, another good fit for this window.`;
  }
  if (Math.abs(chosen.score - alternative.score) < 1e-9) return `${other} scores equally well for this window.`;
  // Attribute the difference using the ranking function itself. Swap one input at a time
  // with the other run's forecast for the same hours, including the nonlinear mogul fit.
  let largestGain = 0;
  let driver: ScoringFactor | undefined;
  for (const factor of scoringFactors) {
    const substituted = chosen.samples.reduce((score, snow, index) => {
      if (factor === 'difficulty') return score + hourlyTrailScore(profile, alternative.trail.difficulty, snow);
      return score + hourlyTrailScore(profile, chosen.trail.difficulty, { ...snow, [factor]: alternative.samples[index][factor] });
    }, 0);
    const gain = chosen.score - substituted;
    if (gain > largestGain) { largestGain = gain; driver = factor; }
  }
  if (!driver) return `${other} offers a similar fit in this window.`;
  const reason = explainFactor(driver, profile, other);
  return chosen.score - alternative.score < 0.05 * chosen.samples.length
    ? `${reason} The two runs score similarly overall.` : reason;
}

const profilePriorities: Record<RiderProfile, string> = {
  family_beginner: 'For a family day, easier terrain and smaller bumps get priority.',
  frontside_carver: 'For carving, groomed snow, corduroy and less ice get priority.',
  powder_freeride: 'For powder laps, the plan favors fresh, drier snow and ungroomed runs.',
  mogul_expert: 'For mogul laps, the plan favors advanced terrain and medium-sized bumps.',
};

export function explainDayPlan(legs: DayPlanLeg[], profile: RiderProfile, maximum: TrailDifficulty): string {
  const rides = legs.filter((leg): leg is DayPlanLeg & { trail: TrailSummary } => leg.trail !== undefined);
  if (!rides.length) return 'Each window needs a run within your difficulty limit, forecast snow cover and an available lift in the simulation.';
  const first = rides[0];
  const last = rides[rides.length - 1];
  const priority = profilePriorities[profile];
  if (first.surface && last.surface && first.surface !== last.surface) {
    return `${priority} The forecast starts with ${first.surface.toLowerCase()} on ${first.trail.name} and ends with ${last.surface.toLowerCase()} on ${last.trail.name}.`;
  }
  if (rides.length > 1 && rides.every((leg) => leg.trail === first.trail)) {
    return `${priority} ${first.trail.name} is the pick for every riding window within your difficulty limit.`;
  }
  const limit = maximum === 'easy' ? 'easy runs' : `runs rated ${maximum} or easier`;
  return `${priority} The plan compares ${limit} around the same lift, with a small preference for changing runs between windows.`;
}

/** Plan connected laps in the active sector. The full polylines include modeled feeders and returns. */
export function buildDayPlan(
  snap: MountainConditionsSnapshot, sector: ResortSectorTerrain, profile: RiderProfile, maximum: TrailDifficulty,
  startHour = 8, operations?: OperationsObservation, timing?: PlanTiming, currentHour?: number,
): DayPlanLeg[] {
  if (snap.resort.id !== sector.spec.resortId || !Number.isFinite(startHour) || startHour >= 16) return [];
  const start = Math.max(8, startHour);
  const fits = sector.trailSummaries.filter((trail) => TRAIL_LEVELS.indexOf(trail.difficulty) <= TRAIL_LEVELS.indexOf(maximum));
  const trails = timing?.trailIds ? fits.filter(trail => timing.trailIds!.includes(trail.trailIdx)) : fits;
  const connectedHarderOnly = fits.length > 0 && !trails.length && Boolean(timing?.trailIds?.length);
  const lift = sector.podLifts[timing?.liftIdx ?? 0];
  type Window = { start: number; end: number; pause?: DayPlanLeg['pause']; trails: TrailSummary[]; options: Candidate[] };
  const windows: Window[] = [];
  const forecastDate = snap.weatherObservation?.forecastDate;
  const liftHours = lift?.index === 0 && operations?.date === forecastDate && operations?.hours &&
    operations.hours.open < operations.hours.close ? operations.hours : undefined;
  const pushSlice = (sliceStart: number, sliceEnd: number, pause: DayPlanLeg['pause'], openTrails: TrailSummary[], hour: number) => {
    if (sliceEnd <= sliceStart) return;
    const previous = windows.at(-1);
    const shared = previous?.trails.filter((trail) => openTrails.includes(trail)) ?? [];
    if (previous && previous.pause === pause && previous.end === sliceStart &&
        (pause || (hour % 2 !== 0 && shared.length > 0))) {
      previous.end = sliceEnd;
      previous.trails = shared;
    } else {
      windows.push({ start: sliceStart, end: sliceEnd, pause, trails: pause ? [] : openTrails, options: [] });
    }
  };
  // Keep the route readable in two-hour blocks, splitting at any hourly or published lift-hour boundary.
  for (let hour = Math.floor(start); hour < 16; hour++) {
    const slotStart = Math.max(start, hour);
    const slotEnd = hour + 1;
    const point = snap.hourly.find((entry) => entry.hour === hour);
    const covered = trails.filter((trail) =>
      (point?.trailSnow?.[trail.trailIdx]?.minDepthCm ?? 0) >= MIN_PLAN_DEPTH_CM ||
      operationAt(operations, forecastDate, hour, trail.id, currentHour) === 'open');
    const closedApplies = closureAppliesToHour(operations, forecastDate, hour, currentHour);
    const openTrails = covered.filter(trail => !(closedApplies && operations?.trails[trail.id] === 'closed'));
    const liftStatus = lift
      ? (lift.index === 0 ? (operations?.lift && operations.lift !== 'unknown' ? operations.lift : operations?.lifts?.[lift.name])
        : operations?.lifts?.[lift.name])
      : undefined;
    const liftClosed = closedApplies && liftStatus === 'closed';
    let pause: DayPlanLeg['pause'];
    if (!point || !lift || !point.trailSnow?.length) pause = 'forecast';
    else if (liftClosed) pause = 'closed';
    else if (isPodLiftOnHold(lift, point, Boolean(point.patrolDelayActive))) pause = 'lift';
    else if (!fits.length || connectedHarderOnly) pause = 'difficulty';
    else if (!trails.length) pause = 'access';
    else if (!covered.length) pause = 'cover';
    else if (!openTrails.length) pause = 'closed';
    if (liftHours && pause !== 'forecast') {
      if (slotEnd <= liftHours.open || slotStart >= liftHours.close) {
        pushSlice(slotStart, slotEnd, 'closed', [], hour);
        continue;
      }
      if (slotStart < liftHours.open) pushSlice(slotStart, liftHours.open, 'closed', [], hour);
      pushSlice(Math.max(slotStart, liftHours.open), Math.min(slotEnd, liftHours.close), pause, openTrails, hour);
      if (liftHours.close < slotEnd) pushSlice(liftHours.close, slotEnd, 'closed', [], hour);
    } else {
      pushSlice(slotStart, slotEnd, pause, openTrails, hour);
    }
  }
  for (const window of windows) {
    if (window.pause) continue;
    const hours = snap.hourly.filter((point) => point.hour >= Math.floor(window.start) && point.hour < window.end);
    for (const trail of window.trails) {
      const snow = hours.map((point) => point.trailSnow?.[trail.trailIdx]);
      if (snow.every((sample): sample is TrailSnowForecast => sample !== undefined)) {
        const candidate = scoreTrail(trail, snow, profile);
        if (timing) {
          const minutes = (window.end - window.start) * 60;
          candidate.timing = estimateLap(trail, sector, profile, minutes, timing);
          // Use the forecast fit across the window and reward runs with higher named-run skiing share per lap.
          candidate.planScore = candidate.score + candidate.timing.namedShare * 0.7 * snow.length;
        }
        window.options.push(candidate);
      }
    }
    if (!window.options.length) window.pause = 'forecast';
  }
  // Maximize the whole day's surface fit. A small repeat cost favors variety when runs ski similarly.
  type Path = { score: number; lastTrail?: number; legs: DayPlanLeg[] };
  let paths: Path[] = [{ score: 0, legs: [] }];
  for (const { start, end, pause, options } of windows) {
    if (pause) {
      const best = paths.reduce((a, b) => a.score >= b.score ? a : b);
      paths = [{ score: best.score, legs: [...best.legs, { start, end, pause }] }];
      continue;
    }
    paths = options.map(({ trail, surface, score, planScore, timing }) => {
      const total = (path: Path) => path.score + (planScore ?? score) - (path.lastTrail === trail.trailIdx ? REPEAT_COST : 0);
      const best = paths.reduce((a, b) => total(a) >= total(b) ? a : b);
      return { score: total(best), lastTrail: trail.trailIdx, legs: [...best.legs, { start, end, trail, surface, ...(timing && { timing }) }] };
    });
  }
  const best = paths.reduce((a, b) => a.score >= b.score ? a : b);
  for (const [index, leg] of best.legs.entries()) {
    if (leg.pause === 'difficulty' && connectedHarderOnly && timing?.trailIds?.length && lift) {
      const easiestRank = Math.min(...timing.trailIds.map(idx => TRAIL_LEVELS.indexOf(sector.trailSummaries[idx].difficulty)));
      const easiest = TRAIL_LEVELS[easiestRank] ?? 'advanced';
      leg.reason = `Connected runs on ${lift.name} are rated ${easiest} or harder — raise Hardest run to plan laps.`;
    }
    if (leg.pause === 'lift') {
      const heldHours = snap.hourly.filter((hour) => hour.hour >= Math.floor(leg.start) && hour.hour < leg.end);
      const wind = heldHours.some((hour) => isPodLiftOnHold(lift, hour, false));
      const patrol = lift.tier === 'upper_ridge' && heldHours.some((hour) => hour.patrolDelayActive);
      leg.reason = wind && patrol ? `Both wind and a modeled patrol delay affect ${lift.name} during this window.`
        : wind ? `Forecast wind reaches the simulated hold threshold for ${lift.name}.`
          : `The simulation expects a morning patrol delay on ${lift.name}.`;
    }
    if (!leg.trail) {
      if (timing && (leg.pause === 'lift' || leg.pause === 'closed')) {
        const next = best.legs.slice(index + 1).find(item => item.trail);
        if (next) leg.fallback = `Recheck the lift for ${next.trail!.name} at ${formatPlanHour(next.start)}.`;
      }
      continue;
    }
    const options = windows[index].options;
    const chosen = options.find((option) => option.trail === leg.trail)!;
    const neighbors = [best.legs[index - 1]?.trail?.trailIdx, best.legs[index + 1]?.trail?.trailIdx];
    leg.reason = explainPick(chosen, options, neighbors, profile);
    if (leg.timing) {
      const alternative = options.filter(option => option !== chosen)
        .sort((a, b) => (b.planScore ?? 0) - (a.planScore ?? 0))[0];
      if (alternative && (chosen.planScore ?? 0) > (alternative.planScore ?? 0) &&
          chosen.score <= alternative.score && leg.timing.namedShare > (alternative.timing?.namedShare ?? 0)) {
        leg.reason = `This lap leaves more estimated time skiing than ${alternative.trail.name} in this window.`;
      }
      const later = best.legs.slice(index + 1).find(item => item.trail && item.start > leg.start &&
        item.surface && ['Spring Corn', 'Corduroy', 'Fresh Powder'].includes(item.surface));
      if (alternative) leg.fallback = `Alternate lap on ${alternative.trail.name}.`;
      else if (later && leg.surface && ['Blue Ice', 'Sun Crust', 'Heavy Slush'].includes(leg.surface)) {
        leg.fallback = `Try ${later.trail!.name} at ${formatPlanHour(later.start)} for ${later.surface!.toLowerCase()}.`;
      }
    }
  }
  return best.legs;
}

function formatPlanHour(hour: number): string {
  return `${String(Math.floor(hour)).padStart(2, '0')}:${String(Math.round((hour % 1) * 60)).padStart(2, '0')}`;
}

// Trip suggestions require dated lift hours and live weather. Presets can still
// be explored through the day plan and the time scrubber.
export function recommendedTripHour(
  snap: MountainConditionsSnapshot, sector: ResortSectorTerrain, profile: RiderProfile, maximum: TrailDifficulty,
  observation: OperationsObservation | undefined, now = new Date(),
): number | null {
  const operations = currentOperations(observation, snap, now.getTime());
  const primaryName = sector.podLifts[0]?.name;
  const primaryClosed = operations?.lift === 'closed' || (primaryName !== undefined && operations?.lifts?.[primaryName] === 'closed');
  if (forecastSource(snap, now) !== 'Weather forecast' || !operations?.hours || primaryClosed) return null;
  const timing = planTiming(sector, undefined, maximum);
  if (timing.liftIdx !== 0 || timing.liftReturnVerified === false) return null;
  const nowHour = resortClock(snap.resort.regionId, now).hour;
  const start = Math.max(8, nowHour);
  const legs = buildDayPlan(snap, sector, profile, maximum, start, operations, timing, nowHour);
  const eligible = snap.hourly.filter(point => {
    const leg = legs.find(item => item.start <= point.hour && point.hour < item.end);
    const trail = leg?.trail;
    if (!trail || operations.trails[trail.id] === 'closed') return false;
    const snow = point.trailSnow?.[trail.trailIdx];
    return snow && goodSnowHour(snow);
  });
  return eligible.length >= 2 ? findBestHourForProfile({ ...snap, hourly: eligible }, profile) : null;
}
