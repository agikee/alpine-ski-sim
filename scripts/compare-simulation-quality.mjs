// Compare saved validate:conditions reports, refusing changes of station, split or target sample.
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

export function compareQuality(control, trial) {
  if (control.resortId !== trial.resortId || control.station.id !== trial.station.id) throw new Error('Different resort or scoring station');
  const key = row => JSON.stringify([row.split, row.metric, row.utc, row.location?.trailId, row.location?.progress, row.source]);
  const originals = new Map(control.rows.map(row => [key(row), row]));
  if (originals.size !== control.rows.length || originals.size !== trial.rows.length) throw new Error('Different or duplicate scoring hours');
  const metrics = new Map(), surfaces = new Map();
  for (const row of trial.rows) {
    const id = key(row), old = originals.get(id);
    if (!old || old.observed !== row.observed || old.baseline !== row.baseline || old.date !== row.date) throw new Error('Different observation or baseline at ' + id);
    originals.delete(id);
    if (row.metric === 'trailSurface') {
      const group = surfaces.get(row.split) ?? { reports: 0, currentCorrect: 0, trialCorrect: 0, firmReports: 0,
        currentMissedFirm: 0, trialMissedFirm: 0 };
      group.reports++;
      group.currentCorrect += Number(old.simulated === row.observed);
      group.trialCorrect += Number(row.simulated === row.observed);
      if (row.observed === 'firm') {
        group.firmReports++;
        group.currentMissedFirm += Number(old.simulated !== 'firm');
        group.trialMissedFirm += Number(row.simulated !== 'firm');
      }
      surfaces.set(row.split, group);
      continue;
    }
    if (![row.observed, row.simulated, old.simulated].every(Number.isFinite)) throw new Error('Missing prediction at ' + id);
    const group = row.split + '/' + row.metric;
    if (!metrics.has(group)) metrics.set(group, []);
    metrics.get(group).push({ date: row.date, current: Math.abs(old.simulated - row.observed),
      trial: Math.abs(row.simulated - row.observed), baseline: Number.isFinite(row.baseline) ? Math.abs(row.baseline - row.observed) : null });
  }
  return { resort: control.resortId, station: control.station.id, trailSurfaces: Object.fromEntries(surfaces), metrics: Object.fromEntries([...metrics].map(([name, rows]) => {
    const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
    const p90 = values => values.toSorted((a,b) => a-b)[Math.ceil(values.length * 0.9) - 1];
    const days = new Map();
    for (const row of rows) days.set(row.date, (days.get(row.date) ?? 0) + row.trial - row.current);
    const deltas = [...days.values()];
    const paired = rows.filter(r => r.baseline !== null);
    return [name, { hours: rows.length, dates: days.size, betterDates: deltas.filter(d => d < -1e-6).length,
      worseDates: deltas.filter(d => d > 1e-6).length, tiedDates: deltas.filter(d => Math.abs(d) <= 1e-6).length,
      currentMAE: mean(rows.map(r => r.current)), trialMAE: mean(rows.map(r => r.trial)),
      baselineHours: paired.length, baselineMAE: paired.length ? mean(paired.map(r => r.baseline)) : null,
      currentMAEWithBaseline: paired.length ? mean(paired.map(r => r.current)) : null,
      trialMAEWithBaseline: paired.length ? mean(paired.map(r => r.trial)) : null,
      currentP90: p90(rows.map(r => r.current)), trialP90: p90(rows.map(r => r.trial)) }];
  })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { positionals } = parseArgs({ allowPositionals: true });
  if (positionals.length !== 2) throw new Error('Supply the control and trial validate:conditions report paths.');
  const reports = await Promise.all(positionals.map(async path => {
    const bytes = await readFile(path);
    return JSON.parse(path.endsWith('.gz') ? gunzipSync(bytes) : bytes);
  }));
  console.log(JSON.stringify(compareQuality(...reports), null, 2));
}
