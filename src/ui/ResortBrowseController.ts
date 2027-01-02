import { IS_SITES_DEMO } from '../deployment.ts';
import { getRegionSpec, getResortProfile, REGION_LIST, RESORT_LIST } from '../sim/resorts/resortRegistry.ts';
import type { RegionId, UnitSystem } from '../sim/types.ts';
import { addDirectoryRows, passDestinations, searchText, showPointWeather } from './PassDirectory.ts';

export function syncBrowseSelectionDom(
  pickerBrowse: HTMLElement,
  lastResortId: string,
  homeResortId: string | null,
): void {
  pickerBrowse.querySelectorAll<HTMLButtonElement>('[data-directory-kind="mapped"]').forEach((button) => {
    const current = button.dataset.directoryResort === lastResortId;
    button.classList.toggle('is-current', current);
    if (current) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
    button.querySelector('.resort-browse-action')!.textContent = current ? 'Viewing in 3D' : 'Ski mapped slopes';
  });
  pickerBrowse.querySelectorAll<HTMLButtonElement>('[data-open-resort]').forEach((button) => {
    const id = button.dataset.openResort;
    const current = id === lastResortId;
    button.classList.toggle('is-current', current);
    if (current) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
    button.querySelector<HTMLElement>('.resort-browse-home')!.hidden = id !== homeResortId;
    button.querySelector('.resort-browse-action')!.textContent = current ? 'Viewing in 3D' : 'Play in 3D';
  });
}

export function updateBrowseResultsDom(params: {
  pickerBrowse: HTMLElement;
  pickerSearch: HTMLInputElement;
  passFilter: HTMLSelectElement;
  directoryRegion: HTMLSelectElement;
  pickerViewButton: HTMLButtonElement;
  browseRegion: string;
  selectedRegionId: RegionId;
  lastResortId: string;
  homeResortId: string | null;
}): { browseComparisonRegion: RegionId | undefined } {
  const {
    pickerBrowse,
    pickerSearch,
    passFilter,
    directoryRegion,
    pickerViewButton,
    browseRegion,
    selectedRegionId,
    lastResortId,
    homeResortId,
  } = params;
  const query = searchText(pickerSearch.value);
  const pass = passFilter.value;
  // Search covers the directory. Clearing it returns to the region the visitor was browsing.
  const region = query ? 'all' : browseRegion;
  const skiRegion = REGION_LIST.find((item) => item.id === region);
  const inRegion = (skiArea?: string, country?: string, subdivision?: string) =>
    region === 'all' || region === skiArea || region === country || region === subdivision ||
    (skiRegion !== undefined && skiRegion.name === subdivision);
  directoryRegion.value = region;
  pickerBrowse.querySelector('#browse-region-heading')!.textContent =
    query ? 'Search results' : skiRegion?.name ?? (region === 'all' ? 'All resorts' : region);
  pickerBrowse.querySelector<HTMLButtonElement>('#reset-resort-filters')!.hidden = !pass && region === 'all' && !query;
  const terms = query.split(/\s+/);
  let browseComparisonRegion: RegionId | undefined;
  let playableCount = 0;
  pickerBrowse.querySelectorAll<HTMLElement>('[data-browse-group]').forEach((group) => {
    const groupRegion = group.dataset.browseGroup as RegionId;
    group.querySelector('h5')!.hidden = region === groupRegion;
    let groupCount = 0;
    group.querySelectorAll<HTMLButtonElement>('[data-open-resort]').forEach((button) => {
      const resort = getResortProfile(button.dataset.openResort!);
      const destination = passDestinations.get(resort.id);
      const passes = destination?.passes ?? [];
      const keywords = searchText([
        ...passes, resort.name, destination?.localName, ...(destination?.aliases ?? []), destination?.place, destination?.country, destination?.subdivision,
        resort.region, getRegionSpec(groupRegion).name, resort.modeledPodLabel,
      ].join(' '));
      const match = inRegion(groupRegion, destination?.country, destination?.subdivision) &&
        (!pass || passes.includes(pass)) && terms.every((term) => keywords.includes(term));
      button.hidden = !match;
      if (match) groupCount++;
    });
    group.hidden = groupCount === 0;
    if (groupCount && (!browseComparisonRegion || groupRegion === selectedRegionId)) {
      browseComparisonRegion = groupRegion;
    }
    playableCount += groupCount;
  });
  pickerViewButton.hidden = !browseComparisonRegion;
  const containers = Object.fromEntries(['mapped', 'group', 'weather'].map((kind) =>
    [kind, pickerBrowse.querySelector<HTMLElement>(`[data-directory-rows="${kind}"]`)!])) as Record<'mapped' | 'group' | 'weather', HTMLElement>;
  if (!IS_SITES_DEMO && !containers.mapped.childElementCount && !containers.weather.childElementCount) {
    addDirectoryRows(containers, new Set(RESORT_LIST.map((r) => r.id)));
    syncBrowseSelectionDom(pickerBrowse, lastResortId, homeResortId);
  }
  const counts = { mapped: 0, group: 0, weather: 0 };
  for (const kind of ['mapped', 'group', 'weather'] as const) {
    const directory = containers[kind].closest('details')!;
    containers[kind].querySelectorAll<HTMLButtonElement>('[data-directory-resort]').forEach((button) => {
      const dest = passDestinations.get(button.dataset.directoryResort!)!;
      const match = inRegion(dest.region, dest.country, dest.subdivision) &&
        (!pass || dest.passes.includes(pass)) && terms.every((term) => button.dataset.keywords!.includes(term));
      button.hidden = !match;
      if (match) counts[kind]++;
    });
    directory.hidden = counts[kind] === 0;
    directory.open = counts[kind] > 0 && (Boolean(query) || playableCount === 0);
    directory.querySelector('[data-result-count]')!.textContent = String(counts[kind]);
  }
  pickerBrowse.querySelector<HTMLElement>('#playable-resorts')!.hidden = playableCount === 0;
  pickerBrowse.querySelector<HTMLButtonElement>('#btn-clear-resort-search')!.hidden = !pickerSearch.value;
  pickerBrowse.querySelector<HTMLElement>('#resort-search-empty')!.hidden = playableCount + counts.mapped + counts.group + counts.weather > 0;
  pickerBrowse.querySelector('#resort-search-status')!.textContent = [
    playableCount ? `${playableCount} playable` : '', counts.mapped ? `${counts.mapped} mapped` : '',
    counts.group ? `${counts.group} group${counts.group === 1 ? '' : 's'}` : '', counts.weather ? `${counts.weather} forecast only` : '',
  ].filter(Boolean).join(' · ') || '0 resorts';
  pickerBrowse.querySelector('#resort-browse-results')!.scrollTop = 0;
  return { browseComparisonRegion };
}

export function openDirectoryWeatherDetail(panel: HTMLElement, id: string, units: UnitSystem): Promise<void> {
  return showPointWeather(panel, id, units);
}
