export function pointForecast(row, data, fetchedAtMs) {
  const current = data?.current, daily = data?.daily;
  if (!current?.time || !Number.isFinite(current.temperature_2m) || !Number.isFinite(data.elevation) ||
      !daily?.time?.length || daily.time.length !== 3) throw new Error('Incomplete destination weather');
  const days = daily.time.map((date, i) => ({ date, lowC: daily.temperature_2m_min?.[i], highC: daily.temperature_2m_max?.[i],
    snowfallCm: daily.snowfall_sum?.[i] }));
  const sourceTimeMs = Date.parse(current.time + ':00Z') - data.utc_offset_seconds * 1000;
  if (!Number.isFinite(sourceTimeMs)) throw new Error('Missing weather source time');
  if (days.some(d => !d.date || ![d.lowC, d.highC, d.snowfallCm].every(Number.isFinite))) throw new Error('Incomplete daily forecast');
  return { id: row.id, fetchedAtMs, sourceTimeMs, time: current.time, timeZone: data.timezone, elevationM: data.elevation,
    tempC: current.temperature_2m, days };
}

export function buildPointForecastUrl(destinations) {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({
    latitude: destinations.map(row => row.lat).join(','),
    longitude: destinations.map(row => row.lon).join(','),
    current: 'temperature_2m',
    daily: 'temperature_2m_min,temperature_2m_max,snowfall_sum',
    timezone: 'auto',
    forecast_days: '3',
  });
  return url;
}
