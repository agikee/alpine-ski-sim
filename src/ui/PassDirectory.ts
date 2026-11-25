import destinations from '../sim/resorts/destinations.mjs';
import { REGION_LIST } from '../sim/resorts/resortRegistry.ts';
import type { UnitSystem } from '../sim/types.ts';

export const passDestinations = new Map(destinations.map(d => [d.id, d]));
export const searchText = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
export const passSource = (pass: string) => pass === 'Ikon' ? 'https://www.ikonpass.com/en/destinations' : 'https://www.epicpass.com/regions.aspx';

/** The named ski regions are shortcuts. The full directory also browses by state, province or country. */
export function addDirectoryRegions(select: HTMLSelectElement): void {
  const groups = new Map<string, Set<string>>();
  for (const destination of passDestinations.values()) {
    const group = destination.subdivision ? destination.country : 'Other countries';
    const areas = groups.get(group) ?? new Set<string>();
    areas.add(destination.subdivision ?? destination.country);
    groups.set(group, areas);
  }
  const names = [...groups.keys()].filter(name => name !== 'Other countries').sort();
  if (groups.has('Other countries')) names.push('Other countries');
  for (const name of names) {
    const areas = groups.get(name)!;
    const group = document.createElement('optgroup');
    group.label = name;
    if (name !== 'Other countries') group.append(new Option(`${name} (all)`, name));
    for (const area of [...areas].sort()) group.append(new Option(area, area));
    select.add(group);
  }
}

export function addWeatherRows(container: HTMLElement, modeled: Set<string>) {
  for (const dest of destinations) {
    if (modeled.has(dest.id)) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'resort-browse-row';
    btn.dataset.weatherResort = dest.id;
    const region = REGION_LIST.find(item => item.id === dest.region);
    btn.dataset.keywords = searchText([
      dest.name, dest.place, dest.country, dest.subdivision, region?.name, dest.group, ...dest.passes,
    ].join(' '));
    const title = document.createElement('span');
    title.className = 'resort-browse-name';
    title.textContent = dest.name;
    const place = document.createElement('span');
    place.className = 'resort-browse-pod';
    place.textContent = dest.place;
    const text = document.createElement('span');
    text.className = 'resort-browse-text';
    text.append(title, place);
    const action = document.createElement('span');
    action.className = 'resort-browse-action';
    action.textContent = 'View forecast';
    btn.append(text, action);
    container.append(btn);
  }
}

interface PointWeather {
  id: string; fetchedAtMs: number; sourceTimeMs: number; time: string; elevationM: number; tempC: number;
  days: { date: string; lowC: number; highC: number; snowfallCm: number }[];
}

export async function showPointWeather(panel: HTMLElement, id: string, units: UnitSystem) {
  const dest = passDestinations.get(id);
  if (!dest) return;
  panel.dataset.id = id;
  panel.hidden = false;
  panel.querySelector('h3')!.textContent = dest.name;
  panel.querySelector('[data-place]')!.textContent = `${dest.place} · Forecast only`;
  const links = panel.querySelector<HTMLElement>('[data-pass-links]')!;
  links.replaceChildren();
  for (const pass of dest.passes) {
    if (links.childNodes.length) links.append(' · ');
    const source = document.createElement('a');
    source.href = passSource(pass);
    source.target = '_blank';
    source.rel = 'noopener';
    source.textContent = `26/27 ${pass} Pass access ↗`;
    links.append(source);
  }
  const output = panel.querySelector<HTMLElement>('[data-weather-output]')!;
  output.textContent = 'Loading forecast…';
  try {
    const res = await fetch(`/forecasts/weather/${id}.json`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error();
    const weather: PointWeather = await res.json();
    if (panel.dataset.id !== id) return;
    if (weather.id !== id || !Number.isFinite(weather.tempC) || !Number.isFinite(weather.fetchedAtMs) || !weather.days?.length) throw new Error();
    const temp = (v: number) => units === 'metric' ? `${Math.round(v)}°C` : `${Math.round(v * 9 / 5 + 32)}°F`;
    const snow = (cm: number) => units === 'metric' ? `${Math.round(cm)} cm` : `${(cm / 2.54).toFixed(1)} in`;
    const el = units === 'metric' ? `${Math.round(weather.elevationM)} m` : `${Math.round(weather.elevationM * 3.281)} ft`;
    const p = document.createElement('p');
    const stale = Date.now() - Math.min(weather.fetchedAtMs, weather.sourceTimeMs ?? weather.fetchedAtMs) >= 4 * 3_600_000;
    p.textContent = `${stale ? 'Last available forecast' : 'Forecast'} · ${temp(weather.tempC)} at ${el} · ${weather.time.replace('T', ' ')} local`;
    const list = document.createElement('ul');
    for (const day of weather.days) {
      const li = document.createElement('li');
      const label = new Date(day.date + 'T12:00:00Z').toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
      li.textContent = `${label} · ${temp(day.lowC)} to ${temp(day.highC)} · ${snow(day.snowfallCm)} snow`;
      list.append(li);
    }
    output.replaceChildren(p, list);
  } catch {
    if (panel.dataset.id === id) output.textContent = 'Weather is currently unavailable for this location.';
  }
}
