import { parseStationData } from './station-observations.mjs';
import { saveOpeningDepthInputs } from './opening-journal.mjs';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { resortInstant } from './morning-depth.mjs';

export const japanDepthVersion = 'japan-jma-depth-v1';
const hourMs = 3_600_000;

// Pin both gauges for the duration of the experiment, independently of the live station catalog.
function gauge(id, name, elevationM) {
  return { id, name, elevationM, provider: 'JMA', depth: true };
}

export const japanDepthSites = {
  'niseko-jp': { ...gauge('16286', 'Kimobetsu', 264), nearby: gauge('16217', 'Kutchan', 176) },
  'furano-jp': { ...gauge('12691', 'Ikutora', 350), nearby: gauge('12626', 'Furano', 174) },
};

function pointBlock(at) {
  const jst = new Date(at + 9 * hourMs);
  const hour = jst.getUTCHours();
  return jst.toISOString().slice(0, 10).replaceAll('-', '') + '_' + String(hour - hour % 3).padStart(2, '0');
}

export async function japanPointDepth(station, block, request = fetch) {
  const url = 'https://www.jma.go.jp/bosai/amedas/data/point/' + station.id + '/' + block + '.json';
  const res = await request(url, { signal: AbortSignal.timeout(8000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return parseStationData(station, await res.json()).filter(s => s.metric === 'depthCm' && pointBlock(s.at) === block);
}

// One map covers all four gauges when the smaller station files omit an hour.
export async function japanMapDepth(at, request = fetch) {
  const stamp = new Date(at + 9 * hourMs).toISOString().slice(0, 13).replace(/[-T]/g, '') + '0000';
  const res = await request('https://www.jma.go.jp/bosai/amedas/data/map/' + stamp + '.json',
    { signal: AbortSignal.timeout(8000) });
  if (res.status === 404) return {};
  if (!res.ok) throw new Error('JMA map HTTP ' + res.status);
  const data = await res.json();
  const readings = {};
  for (const site of Object.values(japanDepthSites)) {
    for (const { id } of [site, site.nearby]) {
      const snow = data[id]?.snow;
      if (snow?.[1] === 0 && Number.isFinite(snow[0]) && snow[0] >= 0 && snow[0] < 1500) readings[id] = snow[0];
    }
  }
  return readings;
}

export async function collectJapanDepthInputs(journal, { clock = () => new Date(), request = fetch } = {}) {
  const now = +clock();
  const lastHour = Math.floor(now / hourMs) * hourMs;
  const known = journal.prepare('SELECT observed FROM depth_inputs WHERE resort=? AND station=? AND observed BETWEEN ? AND ?');
  const failures = [];
  const missingHours = new Set();
  for (const [id, site] of Object.entries(japanDepthSites)) {
    for (const station of [site, site.nearby]) {
      const received = new Set(known.all(id, station.id, now - 24 * hourMs, now).map(r => r.observed));
      const missing = new Set();
      for (let ago = 0; ago < 24; ago++) {
        const at = lastHour - ago * hourMs;
        const hour = new Date(at + 9 * hourMs).getUTCHours();
        if (hour >= 4 && hour <= 16 && !received.has(at)) {
          missing.add(pointBlock(at));
          if (now - at >= 10 * 60000) missingHours.add(at);
        }
      }
      for (const block of missing) {
        try {
          const samples = await japanPointDepth(station, block, request);
          if (samples) saveOpeningDepthInputs(journal, RESORT_REGISTRY[id], station, samples, clock());
        } catch (error) {
          failures.push(station.name + ' ' + block + ' ' + error.message);
          break; // Give the other sites a chance, even on an upstream outage.
        }
      }
    }
  }
  const hasReading = journal.prepare('SELECT 1 FROM depth_inputs WHERE resort=? AND station=? AND observed=?');
  let maps = 0;
  for (const at of [...missingHours].sort((a, b) => b - a)) {
    const pending = Object.entries(japanDepthSites).flatMap(([id, site]) => [site, site.nearby]
      .filter(station => !hasReading.get(id, station.id, at)).map(station => ({ id, station })));
    if (!pending.length) continue;
    try {
      const values = await japanMapDepth(at, request);
      const receipt = clock();
      for (const { id, station } of pending) {
        const value = values[station.id];
        if (Number.isFinite(value)) saveOpeningDepthInputs(journal, RESORT_REGISTRY[id], station,
          [{ metric: 'depthCm', at, value }], receipt);
      }
    } catch (error) { failures.push(error.message); }
    if (++maps === 2) break;
  }
  if (failures.length) throw new Error(failures.join(', '));
}

export function matchJapanDepth(journal, rows, asOf) {
  const lookup = journal.prepare(`SELECT depth FROM depth_inputs WHERE resort=? AND station=? AND observed=?
    AND received>=observed AND received<=?`);
  for (const row of rows) {
    const site = japanDepthSites[row.resort];
    if (!site || row.station !== site.id) continue;
    const target = resortInstant(RESORT_REGISTRY[row.resort].regionId, row.date, String(row.hour).padStart(2, '0') + ':00');
    if (!(target > Date.parse(row.issuedAt) && target <= +asOf)) continue;
    if (row.anchorAt) {
      row.openingDepth = lookup.get(row.resort, site.id, Date.parse(row.anchorAt), Date.parse(row.issuedAt))?.depth;
    }
    row.observed = lookup.get(row.resort, site.id, target, +asOf)?.depth;
    row.nearbyDepth = lookup.get(row.resort, site.nearby.id, target, +asOf)?.depth;
  }
}
