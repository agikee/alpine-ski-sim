import { parseArgs } from 'node:util';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { validationStation } from '../server/station-observations.mjs';
import { shiftDate } from '../server/opening-journal.mjs';
import { distanceKm } from './resort-import/weather.mjs';

const { values: { through } } = parseArgs({ options: { through: { type: 'string' } } });
if (!/^\d{4}-\d{2}-\d{2}$/.test(through ?? '')) throw new Error('Specify the final Japanese ski date with --through YYYY-MM-DD');
const root = 'https://www.jma.go.jp/bosai/amedas/';
const inventory = root + 'const/amedastable.json';
async function json(url, allowMissing = false) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (allowMissing && r.status === 404) return null;
  if (!r.ok) throw new Error('JMA HTTP ' + r.status);
  return r.json();
}
const stations = await json(inventory);
const mornings = [];
for (let i = -6; i <= 0; i++) {
  const date = shiftDate(through, i);
  const url = root + 'data/map/' + date.replaceAll('-', '') + '070000.json';
  mornings.push({ date, url, observations: await json(url, true) });
}
const resorts = RESORT_LIST.filter(r => r.id.endsWith('-jp')).map(resort => {
  const configured = validationStation(resort);
  const near = [];
  for (const [id, s] of Object.entries(stations)) {
    const km = distanceKm(resort.latitudeDeg,resort.longitudeDeg,s.lat[0]+s.lat[1]/60,s.lon[0]+s.lon[1]/60);
    if (km > 30) continue;
    const samples = mornings.flatMap(({date, observations}) => {
      const snow = observations?.[id]?.snow;
      return snow?.[1] === 0 && Number.isFinite(snow[0]) && snow[0]>=0 ? [{date,depthCm:snow[0]}] : [];
    });
    if (id === configured?.id || samples.length) near.push({ id, name:s.enName, configured:id === configured?.id,
      distanceKm:Math.round(km*10)/10, elevationM:s.alt, inElevationRange:s.alt >= resort.baseElevationM && s.alt <= resort.summitElevationM, samples });
  }
  return { resort:resort.id, baseM:resort.baseElevationM, summitM:resort.summitElevationM,
    stations:near.sort((a,b)=>a.distanceKm-b.distanceKm) };
});
console.log(JSON.stringify({ retrievedAt:new Date().toISOString(), inventory, searchRadiusKm:30, hourJST:7,
  dates:mornings.map(({date,url,observations})=>({date,url,available:!!observations})), originalReceiptTimes:'unknown', resorts },null,2));
