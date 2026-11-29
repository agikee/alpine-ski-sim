import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';

export function replayWeather(resort, station, day, useStation = true, elevationTrial = false) {
  const { openingInput, observations, date } = day;
  const open = observations.find(({ local }) => local === `${date}T08:00`);
  const offset = (Date.parse(`${open?.local}:00Z`) - Date.parse(open?.utc)) / 1000;
  const priorReading = useStation && station && Number.isFinite(openingInput?.depthCm) &&
    openingInput.local === `${date}T07:00` &&
    Date.parse(open?.utc) - Date.parse(openingInput.utc) === 3_600_000
    ? {
      triplet: station.id, stationName: station.name,
      snowDepthCm: openingInput.depthCm, observedAt: openingInput.utc, observedDate: openingInput.local,
    }
    : null;
  const pair = day.archivePair.map(block => Number.isFinite(offset) ? { ...block, utc_offset_seconds: offset } : block);
  return parseOpenMeteoResortPayload(resort, pair, priorReading, date, elevationTrial);
}

// Experimental opening state for replay only. Use the daytime kernel's
// sensible and longwave terms and approximate absorbed shortwave for old snow.
// There is no terrain shade estimate for the historical opening weather points.
function openingEnergy(hourly, opening) {
  if (opening < 23) return undefined;
  let wetness = 0;
  let crust = 0;
  let coldContent = 0;
  for (let i = opening - 23; i <= opening; i++) {
    const temp = hourly.temperature_2m?.[i];
    const rain = hourly.rain?.[i];
    const snow = hourly.snowfall?.[i];
    const shortwave = hourly.shortwave_radiation?.[i];
    const cloudCover = hourly.cloud_cover?.[i];
    if (![temp, rain, snow, shortwave, cloudCover].every(Number.isFinite)) return undefined;
    const cloud = Math.min(1, Math.max(0, cloudCover / 100));
    const heat = temp * 0.148 * 0.72 + Math.max(0, shortwave) / 880 * (1 - 0.77) * 7.2
      - (1 - cloud * cloud) * 0.66 + cloud * 0.14;
    if (heat > 0.10) {
      const warming = Math.min(coldContent, heat * 0.42);
      coldContent -= warming;
      const melt = Math.max(0, heat - warming / 0.42 - 0.12) * 0.20;
      wetness += melt;
      crust = Math.max(0, crust - melt * 1.45);
    } else if (heat < -0.10) {
      const frozen = Math.min(wetness, (-heat - 0.10) * 0.26);
      wetness -= frozen;
      crust += frozen * 1.38;
      coldContent += Math.max(0, -heat - 0.10 - frozen / 0.26) * 0.20;
    }
    const exposed = Math.exp(-Math.max(0, snow) / 6);
    wetness = Math.min(1, (wetness * 0.88 + Math.max(0, rain) / 8) * exposed);
    crust = Math.min(1, crust * exposed);
    coldContent = Math.min(1, coldContent);
  }
  return { wetness, crust, coldContent };
}

export function withOpeningEnergy(feed, day) {
  const [base, summit] = day.archivePair.map(({ hourly }) =>
    openingEnergy(hourly, hourly.time.indexOf(`${day.date}T08:00`)));
  return base && summit ? { ...feed, openingSurface: { base, summit } } : undefined;
}

export { simpleSurface } from '../src/sim/surfaceCalibration.ts';
