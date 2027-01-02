import { IS_HEAVENLY_BETA, IS_SITES_DEMO } from '../deployment.ts';
import { renderPointForecast } from './pointForecastView.ts';
import coverage from '../../config/mapped-resorts.json' with { type: 'json' };
import destinations from '../sim/resorts/destinations.mjs';
import { GLOBAL_COMPARISON_REGIONS, REGION_LIST, RESORT_LIST, SIMULATOR_REGISTRY } from '../sim/resorts/resortRegistry.ts';
import type { UnitSystem } from '../sim/types.ts';

export const passDestinations = new Map(destinations.map(d => [d.id, d]));
export const searchText = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
export const passSource = (pass: string) => pass === 'Ikon' ? 'https://www.ikonpass.com/en/destinations' : 'https://www.epicpass.com/regions.aspx';

/** Use the same country grouping for browsing, comparing and the report-only view. */
export function addDirectoryRegions(select: HTMLSelectElement, includeDirectory: boolean): void {
  const groups = new Map<string, Map<string, string>>();
  function add(country: string, name: string, value: string): void {
    if (!groups.has(country)) groups.set(country, new Map());
    groups.get(country)!.set(name, value);
  }
  if (includeDirectory) {
    for (const { country, subdivision } of passDestinations.values()) {
      add(country, country, country);
      if (subdivision) add(country, subdivision, subdivision);
    }
  }
  for (const resort of RESORT_LIST) {
    const region = REGION_LIST.find(item => item.id === resort.regionId);
    if (!region) continue;
    const country = passDestinations.get(resort.id)?.country ?? 'Ski regions';
    add(country, region.name, region.id);
  }
  if (!includeDirectory) {
    for (const group of GLOBAL_COMPARISON_REGIONS) {
      add(group.country, group.name, group.id);
    }
  }
  for (const [country, areas] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    if (areas.size === 1 && areas.has(country)) {
      select.add(new Option(country, country));
      continue;
    }
    const group = document.createElement('optgroup');
    group.label = country;
    if (areas.has(country)) group.append(new Option(`${country} (all regions)`, country));
    for (const [name, value] of [...areas].sort(([a], [b]) => a.localeCompare(b))) {
      if (name !== country) group.append(new Option(name, value));
    }
    select.add(group);
  }
}

export const memberAreas: Record<string, string[]> = coverage.groups;
export const linkedAreas: Record<string, { resortId: string; featureId: string; area: string }> = coverage.links;
const terrainGuides: Record<string, { terrainGuide?: { name: string }; url: string; reason: string }> = coverage.unmapped;
const guideAction = (id: string) => terrainGuides[id]?.terrainGuide ? 'Explore terrain' : 'Resort guide';
export const hasMappedSlope = (id: string) => Object.hasOwn(coverage.areas, id) || Object.hasOwn(linkedAreas, id);

export function addDirectoryRows(containers: Record<'weather' | 'mapped' | 'group', HTMLElement>, modeled: Set<string>) {
  for (const dest of destinations) {
    if (modeled.has(dest.id)) continue;
    const kind = Object.hasOwn(memberAreas, dest.id) ? 'group' : hasMappedSlope(dest.id) ? 'mapped' : 'weather';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'resort-browse-row';
    btn.dataset.directoryResort = dest.id;
    btn.dataset.directoryKind = kind;
    const region = REGION_LIST.find(item => item.id === dest.region);
    btn.dataset.keywords = searchText([
      dest.name, dest.localName, ...(dest.aliases ?? []), dest.place, dest.country, dest.subdivision, region?.name, dest.group, ...dest.passes,
    ].join(' '));
    const title = document.createElement('span');
    title.className = 'resort-browse-name';
    title.textContent = dest.name;
    const place = document.createElement('span');
    place.className = 'resort-browse-pod';
    place.textContent = [dest.localName, dest.place].filter(Boolean).join(' · ');
    const text = document.createElement('span');
    text.className = 'resort-browse-text';
    text.append(title, place);
    const action = document.createElement('span');
    action.className = 'resort-browse-action';
    action.textContent = kind === 'group' ? 'Choose ski area' : kind === 'mapped' ? 'Ski mapped slopes' : guideAction(dest.id);
    btn.append(text, action);
    containers[kind].append(btn);
  }
}

export async function showPointWeather(panel: HTMLElement, id: string, units: UnitSystem) {
  const dest = passDestinations.get(id);
  if (!dest) return;
  panel.dataset.id = id;
  panel.hidden = false;
  panel.querySelector('h3')!.textContent = dest.name;
  const members = memberAreas[id] ?? [];
  panel.querySelector('[data-place]')!.textContent = members.length ? dest.place : `${dest.place} · ${hasMappedSlope(id) ? 'Point forecast' : guideAction(id)}`;
  const note = panel.querySelector<HTMLElement>('[data-map-note]')!;
  const evidence = terrainGuides[id];
  note.replaceChildren();
  note.hidden = !evidence;
  if (evidence) {
    const link = document.createElement('a');
    link.href = evidence.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Operator slope guide ↗';
    note.append(evidence.reason + ' ', link);
    if (evidence.terrainGuide) {
      const relief = document.createElement('a');
      relief.href = '?resort=' + encodeURIComponent(id);
      relief.textContent = 'Explore ' + evidence.terrainGuide.name;
      note.append(' · ', relief);
    }
  }
  const choices = panel.querySelector<HTMLElement>('[data-member-areas]')!;
  choices.replaceChildren();
  if (members.length && Object.hasOwn(SIMULATOR_REGISTRY,id)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'resort-browse-row';
    button.dataset.featured = id;
    button.textContent = 'Ski the featured run · ' + SIMULATOR_REGISTRY[id].modeledPodLabel;
    choices.append(button);
  }
  for (const member of members) {
    const child = passDestinations.get(member);
    if (!child) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'resort-browse-row';
    button.dataset.member = member;
    button.textContent = child.name + (Object.hasOwn(memberAreas, member) ? ' · Choose ski area' : Object.hasOwn(SIMULATOR_REGISTRY, member) || Object.hasOwn(linkedAreas,member) ? ' · Ski in 3D' : ' · ' + guideAction(member));
    choices.append(button);
  }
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
  output.hidden = IS_HEAVENLY_BETA || IS_SITES_DEMO;
  if (!output.hidden) await renderPointForecast(output, id, units);
}
