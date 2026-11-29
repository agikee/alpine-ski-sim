import { checkWeatherPoint, checkWeatherBatch } from '../../server/weather-grid.mjs';
import { weatherResponseError } from '../../server/weather-provider.mjs';
import { buildOpenMeteoBatchUrl, parseOpenMeteoResortPayload } from '../../src/sim/liveResortFeed.ts';
import { pointForecast, buildPointForecastUrl } from '../../src/sim/resorts/pointWeather.mjs';
import { resortTimeZone } from '../../src/sim/trailReports.ts';
import { check, directoryRow, timestamp } from './manifest.mjs';

export const OPEN_METEO = 'https://open-meteo.com/en/docs';
const maxAgeMs = 4 * 3600_000;

export async function captureWeatherBatch(entries, kind, request = fetch) {
  const alpine = kind === 'forecast';
  const url = alpine ? buildOpenMeteoBatchUrl(entries) : buildPointForecastUrl(entries);
  const response = await request(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw weatherResponseError(response);
  const data = await response.json();
  const blocks = Array.isArray(data) ? data : [data];
  const stride = alpine ? 2 : 1;
  checkWeatherBatch(url, blocks);
  const capturedAt = new Date().toISOString();
  return Object.fromEntries(entries.map((entry, index) => [entry.id, {
    capturedAt, data: alpine ? blocks.slice(index * stride, (index + 1) * stride) : blocks[index],
  }]));
}

export function assessWeather(pin, kind, manifest, profile, asOf) {
  const result = { source: OPEN_METEO, capturedAt: pin?.capturedAt ?? null };
  if (!pin) return { ...result, status: 'missing' };
  try {
    const capturedAt = timestamp(pin.capturedAt);
    check(capturedAt <= asOf, 'Weather snapshot is newer than asOf');
    const { data } = pin;
    let sourceTime;
    if (kind === 'forecast') {
      check(Array.isArray(data) && data.length === 2, 'Expected base and summit forecast blocks');
      checkWeatherPoint(data[0], manifest.base, manifest.region.timeZone, manifest.base.elevationM);
      checkWeatherPoint(data[1], manifest.summit, manifest.region.timeZone, manifest.summit.elevationM);
      for (const block of data) {
        const wall = block.current?.time?.slice(0, 16);
        if (!wall) continue;
        const instant = new Date(Date.parse(wall + ':00Z') - block.utc_offset_seconds * 1000);
        const zone = resortTimeZone(manifest.region.id, instant, manifest.region.timeZone);
        const local = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit',
          day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(instant);
        check(local.replace(' ', 'T') === wall, 'Forecast UTC offset does not match the resort clock');
      }
      const feed = parseOpenMeteoResortPayload(profile, data, null, data[0].current?.time?.slice(0, 10));
      check(feed.completeForecast, 'Forecast lacks a complete ski day and its overnight lead-in');
      sourceTime = Date.parse(feed.localTimeIso + ':00Z') - data[0].utc_offset_seconds * 1000;
    } else {
      checkWeatherPoint(data, directoryRow(manifest), manifest.timeZone ?? manifest.region?.timeZone);
      const feed = pointForecast(manifest, data, capturedAt);
      sourceTime = feed.sourceTimeMs;
    }
    check(Number.isFinite(sourceTime) && sourceTime <= asOf, 'Invalid forecast source time');
    const stale = asOf - Math.min(capturedAt, sourceTime) >= maxAgeMs;
    return { ...result, sourceTime: new Date(sourceTime).toISOString(),
      ...(manifest.kind === 'forecast-only' && { timeZone: data.timezone }),
      status: stale ? 'stale' : 'ready' };
  } catch (error) {
    return { ...result, status: 'invalid', reason: error.message };
  }
}

export function distanceKm(lat, lon, otherLat, otherLon) {
  const rad = Math.PI / 180;
  const a = Math.sin((otherLat - lat) * rad / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(otherLat * rad) * Math.sin((otherLon - lon) * rad / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
