import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';

export function replayWeather(resort, station, day, useStation = true) {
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
  return parseOpenMeteoResortPayload(resort, pair, priorReading, date);
}

export { simpleSurface } from '../src/sim/surfaceCalibration.ts';
