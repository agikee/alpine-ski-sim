import resorts, { type DirectoryResort } from 'virtual:resort-directory';
import './landing.css';

const byId = new Map(resorts.map(row => [row.id, row]));
const countries = new Map<string, number>();
for (const resort of resorts) countries.set(resort.country, (countries.get(resort.country) ?? 0) + 1);
const shell = document.querySelector<HTMLElement>('#directory-shell')!;
const body = document.querySelector<HTMLElement>('#directory-body')!;
const url = new URL(location.href);
const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}
function link(label: string, href: string) {
  const node = element('a', label);
  node.href = href;
  return node;
}
function heading(text: string) {
  const h = element('h1', text);
  h.id = 'directory-title';
  return h;
}
function resortRow(resort: DirectoryResort) {
  const row = link('', '?resort=' + encodeURIComponent(resort.id));
  row.className = 'resort-entry';
  row.dataset.resort = resort.id;
  const text = element('span');
  text.append(element('strong', resort.name), element('small', [resort.localName, resort.place].filter(Boolean).join(' · ')));
  const action = resort.kind === 'group' ? 'Choose ski area' : resort.gap?.terrain ? 'Explore terrain' : resort.kind === 'weather' ? 'Resort guide' : 'Ski in 3D';
  row.append(text, element('span', action));
  return row;
}
function directory() {
  const country = new URLSearchParams(location.search).get('country') ?? '';
  shell.classList.remove('directory-home');
  const back = link('All regions', '?');
  const search = element('input');
  search.type = 'search';
  search.placeholder = 'Search by resort, country or region';
  search.setAttribute('aria-label', 'Search all resorts');
  const result = element('div');
  result.className = 'directory-results';
  const summary = element('p');
  summary.className = 'directory-count';
  summary.setAttribute('role', 'status');
  const home = element('div');
  try {
    const prefs = JSON.parse(localStorage.getItem('alpineski_user_prefs_v1') ?? '{}');
    const resort = byId.get(prefs.homeResortId ?? localStorage.getItem('alpine.last-resort') ?? '');
    if (resort) home.append(link('Return to ' + resort.name, '?resort=' + encodeURIComponent(resort.id)));
  } catch { /* Browsing also works without storage. */ }
  const validCountry = countries.has(country);
  if (validCountry) body.replaceChildren(back, heading(country), search, summary, result);
  else {
    shell.classList.add('directory-home');
    body.replaceChildren(heading('Where are you skiing?'), search, home, summary, result);
  }
  const render = () => {
    result.replaceChildren();
    const terms = normalize(search.value).split(/\s+/).filter(Boolean);
    if (!validCountry && !terms.length) {
      summary.textContent = 'Browse by country';
      result.className = 'directory-results countries';
      for (const [name, count] of [...countries].sort(([a],[b]) => a.localeCompare(b))) {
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
    summary.textContent = matches.length ? matches.length + (matches.length === 1 ? ' resort' : ' resorts') : 'No resorts found. Try another name or region.';
    result.append(...matches.map(resortRow));
  };
  search.addEventListener('input', render);
  search.addEventListener('keydown', e => { if (e.key === 'Enter') result.querySelector('a')?.click(); });
  render();
}
function details(resort: DirectoryResort, problem?: string) {
  shell.hidden = false;
  const splash = document.querySelector<HTMLElement>('#boot-splash');
  if (splash) splash.hidden = true;
  body.replaceChildren(link('Choose another resort', '?'), heading(resort.name), element('p', [resort.localName, resort.place].filter(Boolean).join(' · ')));
  if (problem) {
    const alert = element('p', problem);
    alert.setAttribute('role','alert');
    body.append(alert, link('Retry mountain', location.href));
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
      void import('./terrainGuide.ts').then(({showTerrainGuide}) => showTerrainGuide(view, resort.id, terrain.name))
        .catch(() => { view.textContent = 'Terrain could not load. Open the Swiss topographic map below.'; });
    }
  }
  const members = resort.members?.flatMap(id => byId.get(id) ?? []);
  if (members?.length) {
    body.append(element('h2','Choose a ski area'), ...members.map(resortRow));
    if (resort.featured) body.append(link('Ski the featured run', '?resort=' + resort.id + '&view=mountain'));
  }
  if (import.meta.env.MODE !== 'heavenly-beta' && import.meta.env.MODE !== 'sites-demo') {
    const output = element('div', 'Loading point forecast…');
    output.setAttribute('role','status');
    body.append(output);
    void import('../ui/pointForecastView.ts').then(({renderPointForecast}) => {
      let imperial = false;
      try { imperial = JSON.parse(localStorage.getItem('alpineski_user_prefs_v1') ?? '{}').units === 'imperial'; } catch { /* Optional preference. */ }
      return renderPointForecast(output, resort.id, imperial ? 'imperial' : 'metric');
    }).catch(() => { output.textContent = 'Weather is currently unavailable for this location.'; });
  }
}
async function enter() {
  const id = url.searchParams.get('resort');
  const selected = byId.get(id ?? '');
  const sharedSettings = ['wx','hour','area','profile','crowd','mix','weather'].some(key => url.searchParams.has(key));
  if (!id && !sharedSettings && !location.hash.startsWith('#report') && location.hash !== '#trail-report') {
    window.addEventListener('popstate', directory);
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
  body.replaceChildren(heading(selected?.name ?? 'Opening mountain'), element('p','Loading terrain and lifts…'), link('Choose another resort', '?'));
  const splash = document.querySelector<HTMLElement>('#boot-splash')!;
  splash.hidden = false;
  try {
    const { bootstrap } = await import('../main.ts');
    await bootstrap();
    shell.hidden = true;
    if (selected) try { localStorage.setItem('alpine.last-resort',selected.id); } catch { /* Private browsing. */ }
  } catch (err) {
    console.error('Mountain unavailable', err);
    if (fallback) details(fallback, 'The 3D mountain could not open. Check the resort details or choose another mountain.');
    else directory();
  }
}
void enter();
