import { buildOpenMeteoResortUrl, parseOpenMeteoResortPayload } from '../../src/sim/liveResortFeed.ts';
import { pointForecast, buildPointForecastUrl } from '../../src/sim/resorts/pointWeather.mjs';
import { check, directoryRow, timestamp } from './manifest.mjs';

export const OPEN_METEO = 'https://open-meteo.com/en/docs';
const maxAgeMs = 4 * 3600_000;

export async function captureWeather(profile, catalog, kind) {
  const url = kind === 'forecast' ? buildOpenMeteoResortUrl(profile) : buildPointForecastUrl([catalog]);
  return captureResponse(url);
}

export async function capturePointBatch(entries) {
  const { capturedAt, data } = await captureResponse(buildPointForecastUrl(entries));
  const forecasts = Array.isArray(data) ? data : [data];
  check(forecasts.length === entries.length, 'Unexpected number of point forecasts');
  return Object.fromEntries(entries.map((entry, index) => [entry.id, { capturedAt, data: forecasts[index] }]));
}

async function captureResponse(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error('Open-Meteo returned HTTP ' + response.status);
  return { capturedAt: new Date().toISOString(), data: await response.json() };
}

function checkPoint(block, point, timeZone, elevationM) {
  const lonGap = Math.abs(block?.longitude - point.lon);
  // Providers return weather grid-cell centers, which may differ from the requested point.
  check(Math.abs(block?.latitude - point.lat) < 0.25 && Math.min(lonGap, 360 - lonGap) < 0.4, 'Weather location does not match the manifest');
  const canonical = zone => new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  check(typeof block.timezone === 'string' && (!timeZone || canonical(block.timezone) === canonical(timeZone)), 'Forecast time zone does not match the manifest');
  canonical(block.timezone);
  check(elevationM === undefined || Math.abs(block.elevation - elevationM) < 2, 'Forecast elevation does not match the manifest');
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
      checkPoint(data[0], manifest.base, manifest.region.timeZone, manifest.base.elevationM);
      checkPoint(data[1], manifest.summit, manifest.region.timeZone, manifest.summit.elevationM);
      const feed = parseOpenMeteoResortPayload(profile, data, null, data[0].current?.time?.slice(0, 10));
      check(feed.completeForecast, 'Forecast lacks a complete ski day and its overnight lead-in');
      sourceTime = Date.parse(feed.localTimeIso + ':00Z') - data[0].utc_offset_seconds * 1000;
    } else {
      checkPoint(data, directoryRow(manifest), manifest.timeZone ?? manifest.region?.timeZone);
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
