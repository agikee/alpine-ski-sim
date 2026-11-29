// Open-Meteo returns grid-cell centers and echoes the requested terrain elevations.
export function checkWeatherPoint(block, point, timeZone, elevationM) {
  const lonGap = Math.abs(block?.longitude - point.lon);
  if (!Number.isFinite(block?.latitude) || !Number.isFinite(block?.longitude) ||
      Math.abs(block.latitude) > 90 || Math.abs(block.longitude) > 180 ||
      Math.abs(block.latitude - point.lat) >= 0.25 || Math.min(lonGap, 360 - lonGap) >= 0.4)
    throw new Error('Weather location does not match the requested point');
  if (elevationM !== undefined && (!Number.isFinite(block.elevation) || Math.abs(block.elevation - elevationM) >= 2))
    throw new Error('Forecast elevation does not match the requested point');
  if (typeof block.timezone !== 'string' || !block.timezone) throw new Error('Missing forecast time zone');
  const canonical = zone => new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  const actual = canonical(block.timezone);
  if (timeZone && actual !== canonical(timeZone)) throw new Error('Forecast time zone does not match the requested point');
}

export function checkWeatherBatch(url, blocks) {
  const params = new URL(url).searchParams;
  const lat = params.get('latitude').split(',').map(Number);
  const lon = params.get('longitude').split(',').map(Number);
  const elevation = params.get('elevation')?.split(',').map(Number);
  if (blocks.length !== lat.length || blocks.length !== lon.length || (elevation && elevation.length !== blocks.length))
    throw new Error('Unexpected number of weather locations');
  blocks.forEach((block, i) => checkWeatherPoint(block, { lat: lat[i], lon: lon[i] }, undefined, elevation?.[i]));
}
