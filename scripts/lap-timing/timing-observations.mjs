import { courseTimer } from './gates.mjs';
import { courses, network, sections, median } from './pilot.mjs';
import { resortClock } from '../../src/sim/trailReports.ts';

function validTimestamp(value) {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new Error('Timing observations require timezone-qualified timestamps');
  return ms / 1000;
}

const abilities = new Set(['beginner', 'intermediate', 'advanced', 'expert', 'unspecified']);
const localDate = seconds => resortClock('lake_tahoe', new Date(seconds * 1000)).date;

export function loadTimingObservations(bundle) {
  if (bundle?.version !== 1 || bundle.resort !== 'heavenly-tahoe' || bundle.lift !== 'Canyon Express' ||
      bundle.permission !== 'consented' || !Array.isArray(bundle.tracks) || !Array.isArray(bundle.queues)) {
    throw new Error('Expected a consented version 1 packet for Heavenly Canyon Express');
  }
  const descents = [];
  for (const track of bundle.tracks) {
    if (!abilities.has(track.ability) || !['ski', 'snowboard'].includes(track.equipment) || !Array.isArray(track.points)) {
      throw new Error('Track requires ability, equipment and timestamped coordinates');
    }
    const gates = courses.slice(1).map(courseTimer);
    let latest = -Infinity;
    for (const { lat, lon, at } of track.points) {
      const seconds = validTimestamp(at);
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180 || seconds <= latest) {
        throw new Error('Track coordinates must be valid and timestamps strictly increasing');
      }
      latest = seconds;
      const x = (lon - network.origin[0]) * network.metersPerDegreeLon;
      const y = (network.origin[1] - lat) * 111195;
      for (let i = 0; i < gates.length; i++) {
        const pass = gates[i](x, y, seconds);
        if (pass) descents.push({ section: sections[i].name, ability: track.ability, equipment: track.equipment,
          seconds: pass.seconds, date: localDate(pass.start) });
      }
    }
  }
  const queues = bundle.queues.map(row => {
    const entered = validTimestamp(row.enteredAt), boarded = validTimestamp(row.boardedAt);
    if (!Number.isInteger(row.simulatedRiders) || row.simulatedRiders < 1 || boarded < entered || boarded - entered > 3_600) {
      throw new Error('Queue needs a valid wait and a comparable simulation rider count');
    }
    return { date: localDate(entered), seconds: boarded - entered, simulatedRiders: row.simulatedRiders };
  });
  return { descents, queues };
}

function compareDistribution(simulated, recorded) {
  const estimate = median(simulated), measured = median(recorded);
  const p90 = values => values.length ? Math.round(values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.90) - 1]) : null;
  return {
    simulated: { count: simulated.length, medianSec: estimate === null ? null : Math.round(estimate), p90Sec: p90(simulated) },
    observed: { count: recorded.length, medianSec: measured === null ? null : Math.round(measured), p90Sec: p90(recorded) },
    medianDifferenceSec: estimate !== null && measured !== null ? Math.round(estimate - measured) : null,
  };
}

export function independentTimingReport(observations, simulated, waits, riderCount) {
  const measuredQueues = observations.queues.filter(row => row.simulatedRiders === riderCount);
  return {
    matchedDescentCrossings: observations.descents.length,
    independentDescentDates: new Set(observations.descents.map(row => row.date)).size,
    sections: Object.fromEntries(sections.map(({ name }, index) => [name,
      compareDistribution(simulated[index + 1], observations.descents.filter(row => row.section === name).map(row => row.seconds))])),
    descentSamplesByCohort: Object.fromEntries([...new Set(observations.descents.map(row => row.equipment + '/' + row.ability))]
      .map(key => [key, observations.descents.filter(row => row.equipment + '/' + row.ability === key).length])),
    queue: compareDistribution(waits, measuredQueues.map(row => row.seconds)),
    queueDates: new Set(measuredQueues.map(row => row.date)).size,
    otherQueueCohorts: observations.queues.length - measuredQueues.length,
  };
}
