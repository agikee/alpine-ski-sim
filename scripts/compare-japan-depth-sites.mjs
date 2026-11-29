import { parseArgs } from 'node:util';
import { shiftDate } from '../server/opening-journal.mjs';
import { japanDepthSites, japanPointDepth, japanMapDepth } from '../server/japan-depth-trial.mjs';

const { values: { through } } = parseArgs({ options: { through: { type: 'string' } } });
const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(through ?? '') || shiftDate(through, 0) !== through || through >= today)
  throw new Error('Choose a completed Japanese ski date with --through YYYY-MM-DD');
const results = [];
const maps = new Map();
for (const [resort, site] of Object.entries(japanDepthSites)) {
  const rows = [], days = [], unavailableBlocks = [];
  let hourlyMapReadings = 0;
  for (let i = -6; i <= 0; i++) {
    const date = shiftDate(through, i);
    const [gauge, nearer] = await Promise.all([site, site.nearby].map(async station => {
      const readings = new Map();
      for (const start of ['06', '09', '12', '15']) {
        const block = date.replaceAll('-', '') + '_' + start;
        const samples = await japanPointDepth(station, block);
        if (!samples) unavailableBlocks.push({ station: station.id, block });
        for (const sample of samples ?? []) readings.set(sample.at, sample.value);
      }
      return readings;
    }));
    const seven = Date.parse(date + 'T07:00:00+09:00');
    for (let hour = 7; hour <= 16; hour++) {
      const at = seven + (hour - 7) * 3600000;
      if (gauge.has(at) && nearer.has(at)) continue;
      if (!maps.has(at)) maps.set(at, await japanMapDepth(at));
      for (const [station, readings] of [[site, gauge], [site.nearby, nearer]]) {
        const depth = maps.get(at)[station.id];
        if (!readings.has(at) && Number.isFinite(depth)) { readings.set(at, depth); hourlyMapReadings++; }
      }
    }
    const morning = gauge.get(seven), nearbyMorning = nearer.get(seven);
    const hourly = [];
    for (let hour = 8; hour <= 16; hour++) {
      const at = seven + (hour - 7) * 3600000;
      const depth = gauge.get(at), nearbyDepth = nearer.get(at);
      if ([depth, nearbyDepth, morning, nearbyMorning].every(Number.isFinite)) {
        rows.push({ gaugeGap: Math.abs(depth - nearbyDepth), fromTrialMorning: Math.abs(morning - nearbyDepth),
          fromNearbyMorning: Math.abs(nearbyMorning - nearbyDepth) });
        hourly.push({ hour, depth, nearbyDepth });
      }
    }
    days.push({ date, morning: morning ?? null, nearbyMorning: nearbyMorning ?? null, hourly });
  }
  const mean = key => rows.length ? rows.reduce((sum, row) => sum + row[key], 0) / rows.length : null;
  results.push({ resort, station: site.id, name: site.name, nearby: site.nearby.id, nearbyName: site.nearby.name,
    matched: rows.length, possible: 63, dates: days.filter(d => d.hourly.length).length,
    meanStationDifferenceCm: mean('gaugeGap'), maxStationDifferenceCm: rows.length ? Math.max(...rows.map(r => r.gaugeGap)) : null,
    targetNearbyGaugeMaeCm: { usingTrialStationAt7: mean('fromTrialMorning'), usingNearbyStationAt7: mean('fromNearbyMorning') },
    hourlyMapReadings, unavailableBlocks, days });
}
console.log(JSON.stringify({ through, retrievedAt: new Date().toISOString(), zone: 'Asia/Tokyo', units: 'cm',
  source: 'https://www.jma.go.jp/bosai/amedas/data/point/{station}/{YYYYMMDD}_{block}.json',
  fallback: 'https://www.jma.go.jp/bosai/amedas/data/map/{YYYYMMDDHH}0000.json',
  method: 'Retrospective station comparison. Use the two 07:00 readings and compare with exact paired 08:00–16:00 observations. Original receipt times unknown.',
  results }, null, 2));
