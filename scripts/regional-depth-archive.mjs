import { stationHourMs } from '../src/sim/stationClock.ts';
import { parseStationData, regionalSnowStationUrl } from '../server/station-observations.mjs';

import { japanDepthSites } from '../server/japan-depth-trial.mjs';

const japanArchive = 'https://www.data.jma.go.jp/risk/obsdl/show/table';
const japanStations = {
  'niseko-jp': { archiveId:'0060', archiveName:'喜茂別' },
  'furano-jp': { archiveId:'1188', archiveName:'幾寅' },
};

export function historicalDepthStation(resort, configured) {
  const japan = japanStations[resort.id];
  return japan ? { ...japanDepthSites[resort.id], ...japan } : configured;
}

export const bcArchive = 'https://www.env.gov.bc.ca/wsd/data_searches/snow/asws/data/SD_Archive.csv';

// The provincial archive is a UTC matrix of hourly snow depths in cm. Column
// membership differs from the live station feed, and empty fields are missing.
export async function bcStationHistory(lines, station, firstDate, lastDate) {
  let column;
  const readings = new Map();
  for await (const line of lines) {
    if (column === undefined) {
      const names = line.split(',');
      column = names.indexOf(station.id + ' ' + station.name);
      if (names[0] !== 'DATE(UTC)' || column < 1) throw new Error('Hourly BC archive has no column for ' + station.id);
      continue;
    }
    const date = line.slice(0, 10);
    if (date < firstDate || date > lastDate) continue;
    const fields = line.split(',');
    const raw = fields[column]?.trim();
    if (!raw || !/^\d+(?:\.\d+)?$/.test(raw) || Number(raw) >= 1500) continue;
    if (!/^\d{4}-\d\d-\d\d \d\d:00$/.test(fields[0])) continue;
    const at = stationHourMs(fields[0], 0);
    if (!Number.isFinite(at)) continue;
    const utc = new Date(at).toISOString();
    readings.set(utc, { depthCm:Number(raw) });
  }
  if (column === undefined) throw new Error('Empty BC station archive');
  return readings;
}

export function japanStationHistory(payload, station) {
  const location = payload.locations?.find(site => site.station?.num === station.archiveId &&
    site.station.name === station.archiveName && site.station.type === 'amedas');
  const series = location?.timeseries?.find(s => s.metadata?.element?.num === 501 && s.metadata.element.unit === 'cm');
  const times = series?.axis?.timestamp;
  const values = series?.columns?.values;
  if (payload.request?.aggrgPeriod !== 9 || !Array.isArray(times) || times.length !== values?.value?.length ||
      times.length !== values?.remark?.length) throw new Error('Unexpected JMA hourly depth series for ' + station.id);
  const observations = new Map();
  for (const [i, wall] of times.entries()) {
    // Only ski-day hours are consumed. JMA's end-of-day 24:00 belongs to the next day.
    if (!/^\d{4}-\d\d-\d\d (?:0[7-9]|1[0-6]):00$/.test(wall)) continue;
    const depthCm = values.value[i];
    if (values.remark[i] !== 8 || !Number.isFinite(depthCm) || depthCm < 0 || depthCm >= 1500) continue;
    const at = stationHourMs(wall, 9);
    if (Number.isFinite(at)) observations.set(new Date(at).toISOString(), { depthCm });
  }
  return observations;
}

export async function regionalHistory(station, start, end, fetchJson, bcReadings) {
  if (station.provider === 'BC Snow Survey') return { url:bcArchive, observations:bcReadings };
  if (station.provider === 'JMA') {
    const a = start.split('-'), b = end.split('-');
    const form = new URLSearchParams({ stationNumList:JSON.stringify(['a' + station.archiveId]), aggrgPeriod:'9',
      elementNumList:JSON.stringify([['501','']]), interAnnualType:'1',
      ymdList:JSON.stringify([a[0],b[0],a[1],b[1],a[2],b[2]]), option:JSON.stringify({list:['obs'],nyear:0}),
      downloadFlag:'false', rmkFlag:'1', disconnectFlag:'0', kijiFlag:'0', youbiFlag:'0', fukenFlag:'0',
      jikantaiFlag:'0', jikantaiList:'[]' });
    const payload = await fetchJson(japanArchive, { method:'POST', body:form });
    return { url:japanArchive, observations:japanStationHistory(payload, station) };
  }
  const url = regionalSnowStationUrl(station, start, end);
  const readings = parseStationData(station, await fetchJson(url));
  const observations = new Map();
  for (const reading of readings) {
    const utc = new Date(reading.at).toISOString();
    const row = observations.get(utc) ?? {};
    row[reading.metric] = reading.value;
    observations.set(utc, row);
  }
  return { url, observations };
}
