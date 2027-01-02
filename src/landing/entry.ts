import resorts, { type DirectoryResort } from 'virtual:resort-directory';
import { showUndoToast } from '../ui/UndoToast.ts';
import './landing.css';

const FEATURED_3D_IDS = ['heavenly-tahoe', 'niseko-jp', 'epic-bruson-ch', 'whistler-bc'];

const COMPARE_REGION_SHORTCUTS: ReadonlyArray<{ label: string; sub: string; resortId: string; regionId: string }> = [
  { label: 'Lake Tahoe', sub: '4 resorts', resortId: 'heavenly-tahoe', regionId: 'lake_tahoe' },
  { label: 'Colorado', sub: '8 resorts', resortId: 'epic-vail-co', regionId: 'colorado' },
  { label: 'Pyeongchang & Gangwon', sub: '6 resorts', resortId: 'kr-phoenix-pyeongchang', regionId: 'south_korea_gangwon' },
  { label: 'Hokkaido', sub: '3 resorts', resortId: 'niseko-jp', regionId: 'hokkaido' },
  { label: 'Swiss Alps', sub: '5 resorts', resortId: 'epic-verbier-ch', regionId: 'swiss_alps' },
  { label: 'French Alps', sub: '5 resorts', resortId: 'epic-val-thorens-fr', regionId: 'french_alps' },
];

const byId = new Map(resorts.map(row => [row.id, row]));
const countries = new Map<string, number>();
for (const resort of resorts) countries.set(resort.country, (countries.get(resort.country) ?? 0) + 1);
const shell = document.querySelector<HTMLElement>('#directory-shell')!;
const body = document.querySelector<HTMLElement>('#directory-body')!;
const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
let bootedSimulator = false;

function handleDirectoryPopstate() {
  if (bootedSimulator) {
    location.reload();
    return;
  }
  void enter();
}

function attachInPageResortNav(anchor: HTMLAnchorElement) {
  anchor.addEventListener('click', (e) => {
    if (bootedSimulator || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    history.pushState(null, '', anchor.href);
    void enter();
  });
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}
function link(label: string, href: string, className?: string) {
  const node = element('a', label);
  node.href = href;
  if (className) node.className = className;
  return node;
}
function heading(text: string) {
  const h = element('h1', text);
  h.id = 'directory-title';
  return h;
}
function searchIconSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'directory-search-icon');
  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '8.75');
  circle.setAttribute('cy', '8.75');
  circle.setAttribute('r', '5.75');
  circle.setAttribute('stroke', 'currentColor');
  circle.setAttribute('stroke-width', '1.8');
  const line = document.createElementNS(ns, 'path');
  line.setAttribute('d', 'M13.2 13.2L17 17');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', '1.8');
  line.setAttribute('stroke-linecap', 'round');
  svg.append(circle, line);
  return svg;
}
function ridgeSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 360 58');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'directory-loading-ridge');
  const paths = [
    ['M2 52 L68 24 L124 38 L194 8 L262 34 L312 18 L358 52', '1.6', '0.9'],
    ['M2 54 L82 33 L144 43 L206 20 L274 41 L326 29 L358 54', '1.1', '0.45'],
    ['M2 56 L96 42 L162 48 L220 33 L288 47 L338 39 L358 56', '0.9', '0.25'],
  ];
  for (const [d, sw, op] of paths) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', sw);
    p.setAttribute('stroke-opacity', op);
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    svg.append(p);
  }
  return svg;
}
function resortRow(resort: DirectoryResort) {
  const row = link('', '?resort=' + encodeURIComponent(resort.id), 'resort-entry');
  row.dataset.resort = resort.id;
  attachInPageResortNav(row);
  const text = element('span');
  text.append(element('strong', resort.name), element('small', [resort.localName, resort.place].filter(Boolean).join(' · ')));
  const action = resort.kind === 'group' ? 'Choose ski area' : resort.gap?.terrain ? 'Explore terrain' : resort.kind === 'weather' ? 'Resort guide' : 'Ski in 3D';
  row.append(text, element('span', action));
  return row;
}
function readCachedSnowSummary(resortId: string): string | null {
  try {
    const raw = localStorage.getItem(`alpine.publication.v1.${resortId}`);
    if (!raw) return null;
    const feed = JSON.parse(raw) as {
      fetchedAtMs?: number;
      currentBaseTempC?: number;
      tomorrow?: { openingSnowpack?: { freshSnowCm?: number } };
      dailyOutlook?: Array<{ freshSnowCm?: number }>;
    };
    if (!feed || typeof feed.fetchedAtMs !== 'number' || Date.now() - feed.fetchedAtMs > 48 * 3600_000) {
      return null;
    }
    const imperial = (() => {
      try {
        return JSON.parse(localStorage.getItem('alpineski_user_prefs_v1') ?? '{}').units === 'imperial';
      } catch {
        return false;
      }
    })();
    const tmrwSnow = Math.max(
      feed.tomorrow?.openingSnowpack?.freshSnowCm ?? 0,
      feed.dailyOutlook?.[1]?.freshSnowCm ?? 0,
    );
    if (tmrwSnow >= 3) {
      const depth = imperial ? `${Math.max(1, Math.round(tmrwSnow / 2.54))} in` : `${Math.round(tmrwSnow)} cm`;
      return `+${depth} tmrw`;
    }
    if (typeof feed.currentBaseTempC === 'number' && Number.isFinite(feed.currentBaseTempC)) {
      const t = imperial ? `${Math.round(feed.currentBaseTempC * 9 / 5 + 32)}°F` : `${Math.round(feed.currentBaseTempC)}°C`;
      return `${t} base`;
    }
  } catch {
    // Cached preview is optional and never triggers network fetches.
  }
  return null;
}

function buildWatchlistSection(onChanged: () => void): HTMLElement | null {
  let savedIds: string[] = [];
  try {
    const prefs = JSON.parse(localStorage.getItem('alpineski_user_prefs_v1') ?? '{}');
    if (Array.isArray(prefs.savedResortIds)) {
      savedIds = prefs.savedResortIds.filter((id: unknown): id is string => typeof id === 'string');
    }
  } catch {
    return null;
  }
  const savedResorts = savedIds
    .map(id => byId.get(id))
    .filter((r): r is DirectoryResort => Boolean(r));
  if (savedResorts.length === 0) return null;

  const section = element('section');
  section.className = 'directory-watchlist';
  section.setAttribute('aria-labelledby', 'watchlist-title');

  const head = element('div');
  head.className = 'directory-watchlist-head';
  const title = element('h2', 'My mountains');
  title.id = 'watchlist-title';
  head.append(title);

  if (savedResorts.length >= 2) {
    const compareHref = `?resort=${encodeURIComponent(savedResorts[0].id)}&compare=saved`;
    const compareBtn = link(`Compare my ${savedResorts.length} mountains →`, compareHref, 'watchlist-compare-btn');
    attachInPageResortNav(compareBtn);
    head.append(compareBtn);
  }

  const grid = element('div');
  grid.className = 'directory-watchlist-grid';
  for (const resort of savedResorts) {
    const item = element('div');
    item.className = 'watchlist-card';
    const mainLink = link('', '?resort=' + encodeURIComponent(resort.id), 'watchlist-card-link');
    attachInPageResortNav(mainLink);
    const text = element('span');
    const cachedTag = readCachedSnowSummary(resort.id);
    const subParts = [resort.region, resort.country].filter(Boolean).join(' · ') || resort.place;
    text.append(
      element('strong', resort.name),
      element('small', cachedTag ? `${subParts} · ${cachedTag}` : subParts),
    );
    mainLink.append(text);

    const removeBtn = element('button', '★');
    removeBtn.type = 'button';
    removeBtn.className = 'watchlist-unstar-btn';
    removeBtn.title = `Remove ${resort.name} from My Mountains`;
    removeBtn.setAttribute('aria-label', `Remove ${resort.name} from My Mountains`);
    removeBtn.addEventListener('click', () => {
      let prevSaved: string[] = [];
      try {
        const prefs = JSON.parse(localStorage.getItem('alpineski_user_prefs_v1') ?? '{}');
        prevSaved = Array.isArray(prefs.savedResortIds) ? [...prefs.savedResortIds] : [];
        const next = prevSaved.filter((id: unknown) => id !== resort.id);
        if (next.length > 0) prefs.savedResortIds = next;
        else delete prefs.savedResortIds;
        localStorage.setItem('alpineski_user_prefs_v1', JSON.stringify(prefs));
      } catch { /* Storage optional */ }
      onChanged();
      showUndoToast({
        message: `Removed ${resort.name} from My Mountains`,
        onUndo: () => {
          try {
            const prefs = JSON.parse(localStorage.getItem('alpineski_user_prefs_v1') ?? '{}');
            prefs.savedResortIds = prevSaved;
            localStorage.setItem('alpineski_user_prefs_v1', JSON.stringify(prefs));
          } catch { /* Storage optional */ }
          onChanged();
        },
      });
    });

    item.append(mainLink, removeBtn);
    grid.append(item);
  }

  section.append(head, grid);
  return section;
}
function buildFeaturedSection(): HTMLElement | null {
  const picks = FEATURED_3D_IDS.map(id => byId.get(id)).filter((r): r is DirectoryResort => !!r && r.kind === 'mountain');
  if (!picks.length) return null;
  const section = element('section');
  section.className = 'directory-featured';
  section.setAttribute('aria-labelledby', 'featured-mountains-title');
  const title = element('h2', 'Featured 3D mountains');
  title.id = 'featured-mountains-title';
  const grid = element('div');
  grid.className = 'directory-featured-grid';
  for (const resort of picks) {
    const card = link('', '?resort=' + encodeURIComponent(resort.id), 'featured-resort-card');
    attachInPageResortNav(card);
    const text = element('span');
    const cachedTag = readCachedSnowSummary(resort.id);
    const subParts = [resort.region, resort.country].filter(Boolean).join(' · ') || resort.place;
    text.append(
      element('strong', resort.name),
      element('small', cachedTag ? `${subParts} · ${cachedTag}` : subParts),
    );
    const cta = element('span', 'Ski in 3D');
    cta.className = 'featured-resort-cta';
    card.append(text, cta);
    grid.append(card);
  }
  section.append(title, grid);
  return section;
}
function buildCompareRegionsGrid(): HTMLElement {
  const row = element('div');
  row.className = 'directory-compare-grid';
  for (const item of COMPARE_REGION_SHORTCUTS) {
    const href = `?resort=${encodeURIComponent(item.resortId)}&compare=${encodeURIComponent(item.regionId)}`;
    const pill = link('', href, 'compare-region-pill');
    attachInPageResortNav(pill);
    pill.append(element('strong', item.label), element('small', item.sub));
    row.append(pill);
  }
  return row;
}
function buildCompareRegionsSection(): HTMLElement {
  const section = element('section');
  section.className = 'directory-compare';
  section.setAttribute('aria-labelledby', 'compare-regions-title');
  const title = element('h2', 'Compare mountains by region');
  title.id = 'compare-regions-title';
  section.append(title, buildCompareRegionsGrid());
  return section;
}
function buildDirectoryFooter(): HTMLElement {
  const footer = element('footer');
  footer.className = 'directory-footer';
  const copy = element('span', 'Weather from Open-Meteo & SNOTEL · Trail geometry from OpenSkiMap & OpenStreetMap');
  const statusLink = link('System status ↗', '/status.html', 'directory-status-link');
  statusLink.target = '_blank';
  statusLink.rel = 'noopener noreferrer';
  footer.append(copy, statusLink);
  return footer;
}
function directory() {
  const country = new URLSearchParams(location.search).get('country') ?? '';
  shell.classList.remove('directory-home');
  const back = link('All regions', '?', 'directory-back');
  const searchWrap = element('div');
  searchWrap.className = 'directory-search-wrap';
  const search = element('input');
  search.type = 'search';
  search.name = 'q';
  search.placeholder = 'Search resorts, country, or region…';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.setAttribute('aria-label', 'Search all resorts');
  searchWrap.append(searchIconSvg(), search);
  const result = element('div');
  result.className = 'directory-results';
  const summary = element('p');
  summary.className = 'directory-count';
  summary.setAttribute('role', 'status');
  const home = element('div');
  home.className = 'directory-return-wrap';
  try {
    const prefs = JSON.parse(localStorage.getItem('alpineski_user_prefs_v1') ?? '{}');
    const primaryId = prefs.homeResortId ?? localStorage.getItem('alpine.last-resort') ?? '';
    const resort = byId.get(primaryId);
    if (resort) {
      const returnLink = link('Return to ' + resort.name, '?resort=' + encodeURIComponent(resort.id), 'directory-return-link');
      attachInPageResortNav(returnLink);
      home.append(returnLink);
    }
    const rawRecent: unknown = JSON.parse(localStorage.getItem('alpine.recent-resorts') ?? '[]');
    const recentResorts = Array.isArray(rawRecent)
      ? rawRecent
        .filter((id): id is string => typeof id === 'string' && id !== primaryId)
        .map(id => byId.get(id))
        .filter((r): r is DirectoryResort => Boolean(r))
        .slice(0, 3)
      : [];
    if (recentResorts.length > 0) {
      const row = element('div');
      row.className = 'directory-recent-row';
      row.append(element('span', 'Recent:'));
      for (const r of recentResorts) {
        const chip = link(r.name, '?resort=' + encodeURIComponent(r.id), 'directory-recent-chip');
        attachInPageResortNav(chip);
        row.append(chip);
      }
      home.append(row);
    }
  } catch { /* Browsing also works without storage. */ }
  const watchlist = buildWatchlistSection(() => directory());
  const featured = buildFeaturedSection();
  const compareSection = buildCompareRegionsSection();
  const footer = buildDirectoryFooter();
  const validCountry = countries.has(country);
  const titleEl = heading(validCountry ? country : 'Where are you skiing?');
  const subtitleEl = element(
    'p',
    'Simulate tomorrow’s snow, weather, and lift crowds in 3D across 264 resorts, then compare mountains to pick where to ride.',
  );
  subtitleEl.className = 'directory-subtitle';
  back.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    history.pushState(null, '', '?');
    directory();
  });
  if (validCountry) body.replaceChildren(back, titleEl, searchWrap, summary, result);
  else {
    shell.classList.add('directory-home');
    body.replaceChildren(...[titleEl, subtitleEl, searchWrap, home, watchlist, featured, compareSection, summary, result, footer].filter((n): n is HTMLElement => !!n));
  }
  const render = () => {
    result.replaceChildren();
    const terms = normalize(search.value).split(/\s+/).filter(Boolean);
    if (watchlist) watchlist.hidden = validCountry || terms.length > 0;
    if (featured) featured.hidden = validCountry || terms.length > 0;
    compareSection.hidden = validCountry || terms.length > 0;
    footer.hidden = validCountry || terms.length > 0;
    subtitleEl.hidden = validCountry || terms.length > 0;
    home.hidden = terms.length > 0;
    if (validCountry) {
      titleEl.textContent = terms.length > 0 ? 'Search results' : country;
    }
    if (!validCountry && !terms.length) {
      summary.textContent = 'Browse by country';
      result.className = 'directory-results countries';
      for (const [name, count] of [...countries].sort(([a], [b]) => a.localeCompare(b))) {
        const button = element('button');
        button.append(element('strong', name), element('small', count + (count === 1 ? ' resort' : ' resorts')));
        button.onclick = () => {
          history.pushState(null, '', '?country=' + encodeURIComponent(name));
          directory();
          const title = body.querySelector('h1')!;
          title.tabIndex = -1;
          title.focus();
        };
        result.append(button);
      }
      return;
    }
    result.className = 'directory-results';
    const matches = resorts.filter(r => {
      if (!terms.length) return r.country === country;
      const keywords = normalize([r.name, r.localName, ...(r.aliases ?? []), r.country, r.subdivision, r.region, r.place].join(' '));
      return terms.every(t => keywords.includes(t));
    });
    const countLabel = matches.length + (matches.length === 1 ? ' resort' : ' resorts');
    summary.textContent = matches.length
      ? (validCountry && terms.length > 0 ? `${countLabel} across all regions` : countLabel)
      : 'No resorts found. Try another name or region.';
    if (matches.length === 0) {
      const clearBtn = element('button', 'Clear search');
      clearBtn.type = 'button';
      clearBtn.className = 'directory-clear-btn';
      clearBtn.addEventListener('click', () => {
        search.value = '';
        render();
        search.focus();
      });
      const recovery = element('section');
      recovery.className = 'directory-compare';
      recovery.append(element('h2', 'Or compare a region'), buildCompareRegionsGrid());
      result.append(clearBtn, recovery);
      return;
    }
    result.append(...matches.map(resortRow));
  };
  search.addEventListener('input', render);
  search.addEventListener('keydown', e => {
    if (e.key === 'Enter') result.querySelector('a')?.click();
    else if (e.key === 'ArrowDown') {
      const first = result.querySelector<HTMLElement>('a.resort-entry, button');
      if (first) {
        e.preventDefault();
        first.focus();
      }
    } else if (e.key === 'Escape' && search.value) {
      search.value = '';
      render();
    }
  });
  result.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (search.value) {
        search.value = '';
        render();
      }
      search.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = Array.from(result.querySelectorAll<HTMLElement>('a.resort-entry, button'));
    const target = e.target instanceof Element ? e.target.closest<HTMLElement>('a.resort-entry, button') : null;
    const idx = target ? items.indexOf(target) : -1;
    if (idx === -1) return;
    if (e.key === 'ArrowDown') {
      const next = items[idx + 1];
      if (next) {
        e.preventDefault();
        next.focus();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (idx === 0) search.focus();
      else items[idx - 1].focus();
    }
  });
  render();
}
function details(resort: DirectoryResort, problem?: string) {
  shell.hidden = false;
  shell.classList.remove('directory-home');
  const splash = document.querySelector<HTMLElement>('#boot-splash');
  if (splash) splash.hidden = true;
  const placeEl = element('p', [resort.localName, resort.place].filter(Boolean).join(' · '));
  placeEl.className = 'directory-place';
  body.replaceChildren(link('Choose another resort', '?', 'directory-back'), heading(resort.name), placeEl);
  if (problem) {
    const alert = element('p', problem);
    alert.className = 'directory-alert';
    alert.setAttribute('role', 'alert');
    body.append(alert, link('Retry mountain', location.href, 'directory-featured-cta'));
  }
  if (resort.gap) {
    const { reason, url, terrain } = resort.gap;
    body.append(element('p', reason), link('Operator slope guide', url));
    if (terrain) {
      const view = element('section', 'Loading terrain…');
      view.className = 'terrain-guide';
      view.setAttribute('aria-label', terrain.name);
      const sources = element('p');
      sources.append(link('Cantonal zoning plan', terrain.plan), ' · ', link('Swiss topographic map', terrain.topo));
      body.append(element('h2', terrain.name), view, sources);
      void import('./terrainGuide.ts').then(({ showTerrainGuide }) => showTerrainGuide(view, resort.id, terrain.name))
        .catch(() => { view.textContent = 'Terrain could not load. Open the Swiss topographic map below.'; });
    }
  }
  const members = resort.members?.flatMap(id => byId.get(id) ?? []);
  if (members?.length) {
    if (resort.featured) body.append(link('Ski the featured run', '?resort=' + resort.id + '&view=mountain', 'directory-featured-cta'));
    const list = element('div');
    list.className = 'directory-results';
    list.append(...members.map(resortRow));
    body.append(element('h2', 'Choose a ski area'), list);
  }
  if (import.meta.env.MODE !== 'sites-demo' && (import.meta.env.MODE !== 'heavenly-beta' || Boolean(problem))) {
    const output = element('div', 'Loading live snow conditions…');
    output.setAttribute('role', 'status');
    body.append(output);
    const loadFallback = async () => {
      let imperial = false;
      try { imperial = JSON.parse(localStorage.getItem('alpineski_user_prefs_v1') ?? '{}').units === 'imperial'; } catch { /* Optional preference. */ }
      if (import.meta.env.MODE === 'heavenly-beta' && resort.kind === 'mountain') {
        const [{ getResortProfile }, { fetchPublishedRegion }, { liveWeatherAvailable }] = await Promise.all([
          import('../sim/resorts/resortRegistry.ts'),
          import('../sim/publishedWeather.ts'),
          import('../deployment.ts'),
        ]);
        if (liveWeatherAvailable(resort.id)) {
          const profile = getResortProfile(resort.id);
          const feeds = await fetchPublishedRegion([profile]);
          const feed = feeds[resort.id];
          if (feed?.hourlySlots?.length) {
            const slots = feed.hourlySlots.filter(s => s.hour >= 8 && s.hour <= 16);
            const table = element('table');
            table.className = 'webgl-fallback-table';
            const fmtT = (c: number) => imperial ? `${Math.round(c * 9 / 5 + 32)}°F` : `${Math.round(c)}°C`;
            const fmtW = (k: number) => imperial ? `${Math.round(k * 0.621371)} mph` : `${Math.round(k)} km/h`;
            const fmtD = (cm: number) => imperial ? `${Math.round(cm / 2.54)} in` : `${Math.round(cm)} cm`;
            const summary = element('p', `Live forecast (${feed.forecastDate}) · Base ${fmtD(feed.settledBaseCm)} · Summit ${fmtD(feed.summitSnowDepthCm)}`);
            const head = element('thead');
            const hr = element('tr');
            for (const col of ['Hour', 'Base / Summit', 'Wind', 'Snowfall']) hr.append(element('th', col));
            head.append(hr);
            const tbody = element('tbody');
            for (const s of slots) {
              const tr = element('tr');
              tr.append(
                element('td', `${String(s.hour).padStart(2, '0')}:00`),
                element('td', `${fmtT(s.baseTempC)} / ${fmtT(s.summitTempC)}`),
                element('td', fmtW(s.summitWindKmh)),
                element('td', s.snowfallCmHr > 0 ? `${fmtD(s.snowfallCmHr)}/h` : '—'),
              );
              tbody.append(tr);
            }
            table.append(head, tbody);
            output.replaceChildren(summary, table);
            return;
          }
        }
      }
      const { renderPointForecast } = await import('../ui/pointForecastView.ts');
      await renderPointForecast(output, resort.id, imperial ? 'imperial' : 'metric');
    };
    void loadFallback().catch(() => { output.textContent = 'Weather is currently unavailable for this location.'; });
  }
}
function renderLoadingStage(selected?: DirectoryResort) {
  shell.classList.remove('directory-home');
  const stage = element('div');
  stage.className = 'directory-loading-stage';
  const title = heading(selected?.name ?? 'Opening mountain');
  const subtitleText = [selected?.region, selected?.place].filter(Boolean).join(' · ');
  const status = element('p', 'Loading terrain and lifts…');
  status.className = 'directory-loading-status';
  status.setAttribute('role', 'status');
  const bar = element('div');
  bar.className = 'directory-loading-bar';
  bar.setAttribute('aria-hidden', 'true');
  stage.append(title);
  if (subtitleText) {
    const place = element('p', subtitleText);
    place.className = 'directory-loading-place';
    stage.append(place);
  }
  stage.append(ridgeSvg(), bar, status, link('Choose another resort', '?', 'directory-back'));
  body.replaceChildren(stage);
}
async function enter() {
  const url = new URL(location.href);
  const id = url.searchParams.get('resort');
  const selected = byId.get(id ?? '');
  const sharedSettings = ['wx', 'hour', 'area', 'profile', 'crowd', 'mix', 'weather'].some(key => url.searchParams.has(key));
  if (!id && !sharedSettings && !location.hash.startsWith('#report') && location.hash !== '#trail-report') {
    return directory();
  }
  if (id && !selected) {
    directory();
    body.prepend(element('p', 'This resort is unavailable in this edition. Choose another resort below.'));
    return;
  }
  if (selected && (selected.kind === 'weather' || (selected.kind === 'group' && !(selected.featured && (sharedSettings || url.searchParams.get('view') === 'mountain'))))) {
    return details(selected);
  }
  const fallback = selected ?? byId.get('heavenly-tahoe');
  renderLoadingStage(selected);
  const splash = document.querySelector<HTMLElement>('#boot-splash')!;
  splash.hidden = false;
  try {
    const { bootstrap } = await import('../main.ts');
    bootedSimulator = true;
    await bootstrap();
    shell.hidden = true;
    if (selected) {
      try {
        localStorage.setItem('alpine.last-resort', selected.id);
        const raw: unknown = JSON.parse(localStorage.getItem('alpine.recent-resorts') ?? '[]');
        const list = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v !== selected.id) : [];
        localStorage.setItem('alpine.recent-resorts', JSON.stringify([selected.id, ...list].slice(0, 4)));
      } catch { /* Private browsing. */ }
    }
  } catch (err) {
    bootedSimulator = false;
    splash.hidden = true;
    console.error('Mountain unavailable', err);
    if (fallback) details(fallback, 'The 3D mountain could not open. Check the resort details or choose another mountain.');
    else directory();
  }
}
window.addEventListener('popstate', handleDirectoryPopstate);
document.addEventListener('keydown', (e) => {
  if (bootedSimulator || shell.hidden || e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const target = e.target as HTMLElement | null;
  if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
  const searchInput = body.querySelector<HTMLInputElement>('input[type="search"]');
  if (searchInput && !searchInput.hidden) {
    e.preventDefault();
    searchInput.focus();
  }
});
void enter();
