import type { UnitSystem } from '../sim/types.ts';

interface PointWeather {
  id: string; fetchedAtMs: number; sourceTimeMs: number; time: string; elevationM: number; tempC: number;
  days: { date: string; lowC: number; highC: number; snowfallCm: number }[];
}

const pointWeatherCache = new Map<string, PointWeather>();

function renderWeatherDom(output: HTMLElement, weather: PointWeather, units: UnitSystem, forceStale = false) {
  const temp = (v: number) => units === 'metric' ? `${Math.round(v)}°C` : `${Math.round(v * 9 / 5 + 32)}°F`;
  const snow = (cm: number) => units === 'metric' ? `${Math.round(cm)} cm` : `${(cm / 2.54).toFixed(1)} in`;
  const el = units === 'metric' ? `${Math.round(weather.elevationM)} m` : `${Math.round(weather.elevationM * 3.281)} ft`;
  const p = document.createElement('p');
  const stale = forceStale || Date.now() - Math.min(weather.fetchedAtMs, weather.sourceTimeMs ?? weather.fetchedAtMs) >= 4 * 3_600_000;
  p.textContent = `${stale ? 'Last available forecast' : 'Forecast'} · ${temp(weather.tempC)} at ${el} · ${weather.time.replace('T', ' ')} local`;
  const list = document.createElement('ul');
  for (const day of weather.days) {
    const li = document.createElement('li');
    const label = new Date(day.date + 'T12:00:00Z').toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
    li.textContent = `${label} · ${temp(day.lowC)} to ${temp(day.highC)} · ${snow(day.snowfallCm)} snow`;
    list.append(li);
  }
  output.replaceChildren(p, list);
}

export async function renderPointForecast(output: HTMLElement, id: string, units: UnitSystem) {
  output.dataset.weatherResort = id;
  output.textContent = 'Loading forecast…';
  try {
    const res = await fetch(`/forecasts/weather/${id}.json`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error();
    const weather: PointWeather = await res.json();
    if (output.dataset.weatherResort !== id) return;
    if (!weather || weather.id !== id || !Number.isFinite(weather.tempC) || !Number.isFinite(weather.fetchedAtMs) || typeof weather.time !== 'string' || !Number.isFinite(weather.elevationM) || !Array.isArray(weather.days) || !weather.days.length ||
        weather.days.some(day => !day || !/^\d{4}-\d{2}-\d{2}$/.test(day.date) || ![day.lowC, day.highC, day.snowfallCm].every(Number.isFinite))) throw new Error();
    pointWeatherCache.set(id, weather);
    renderWeatherDom(output, weather, units);
  } catch {
    if (output.dataset.weatherResort !== id) return;
    const cached = pointWeatherCache.get(id);
    if (cached) {
      renderWeatherDom(output, cached, units, true);
      return;
    }
    const p = document.createElement('p');
    p.textContent = 'Weather is currently unavailable for this location. ';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'hud-btn';
    retry.textContent = 'Retry';
    retry.onclick = () => { void renderPointForecast(output, id, units); };
    p.append(retry);
    output.replaceChildren(p);
  }
}
