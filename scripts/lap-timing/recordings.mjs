// Refresh aggregate observations. Raw locations, profile data and biometrics are never saved.
import { writeFile } from 'node:fs/promises';
import { courseTimer, makeCourse } from './gates.mjs';
import { courses, network, sections } from './pilot.mjs';

const tripIds = [256041893, 256231181, 256413773, 256689872, 257337676];
async function measureTrip(id) {
  const source = 'https://ridewithgps.com/trips/' + id;
  const response = await fetch(source + '.json', { signal: AbortSignal.timeout(45000) });
  if (!response.ok) throw new Error(source + ' returned ' + response.status);
  const trip = await response.json();
  if (trip.id !== id || !Array.isArray(trip.track_points) || !trip.track_points.length) throw new Error('Invalid trip ' + id);
  const gates = courses.map(courseTimer);
  // An intervening ride on another chair breaks the sequence of Canyon laps.
  const others = network.features.filter(f => f.kind === 'lift' && f.name !== 'Canyon Express')
    .map(f => courseTimer(makeCourse(f.paths[0], 25, 0.25, 0.75)));
  const times = gates.map(() => []), slowTimes = sections.map(() => []), successiveAscentsSec = [];
  let priorStart, previous;
  for (const p of trip.track_points) {
    const x = (p.x - network.origin[0]) * network.metersPerDegreeLon;
    const y = (network.origin[1] - p.y) * 111195;
    if (![x, y, p.t].every(Number.isFinite)) {
      previous = priorStart = undefined;
      for (const timer of [...gates, ...others]) timer(Infinity, Infinity, 0);
      continue;
    }
    // Permit an auto-paused recorder only if it resumes nearby. Long gaps could
    // hide an unobserved excursion even if the skier returns to the same place.
    if (previous && (p.t <= previous.t || p.t - previous.t > 120 ||
      (p.t - previous.t > 15 && Math.hypot(x - previous.x, y - previous.y) > 25))) priorStart = undefined;
    previous = { x, y, t: p.t };
    for (const timer of others) if (timer(x, y, p.t)) priorStart = undefined;
    for (let i = 0; i < gates.length; i++) {
      const pass = gates[i](x, y, p.t);
      if (!pass) continue;
      times[i].push(Math.round(pass.seconds));
      if (i > 0) slowTimes[i - 1].push(Math.round(pass.slowProgressSec));
      if (i === 0) {
        if (priorStart !== undefined) successiveAscentsSec.push(Math.round(pass.start - priorStart));
        priorStart = pass.start;
      }
    }
  }
  return { source, date: new Date(trip.departed_at * 1000).toISOString().slice(0, 10),
    role: id === 257337676 ? 'holdout' : 'calibration',
    cableSec: times[0], sectionsSec: Object.fromEntries(sections.map((s, i) => [s.name, times[i + 1]])),
    sectionSlowProgressSec: Object.fromEntries(sections.map((s, i) => [s.name, slowTimes[i]])), successiveAscentsSec };
}

const records = [];
for (const id of tripIds) records.push(await measureTrip(id));
await writeFile(new URL('./observations.json', import.meta.url), JSON.stringify(records, null, 2) + '\n');
