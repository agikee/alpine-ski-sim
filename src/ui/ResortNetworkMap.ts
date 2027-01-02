import { surfaceKeyMarkup } from './snowSurfaceKey.ts';
import { SNOW_SURFACES, surfaceCategory, surfaceDash } from '../render/terrainLayers.ts';
import type { TrailRideCondition } from '../sim/SkierSimulation.ts';
import type { AtlasOperatingStatus, OperationsObservation } from '../sim/forecastTrust.ts';
import { acceptedLiftRideSec, liftTiming, type LiftTiming } from '../sim/liftTiming.ts';
import { describeMapLine, displayName, liftCableMeters, linkedLiftRide, loadNetwork, loadNetworkTerrain, mapNameKey, matchAtlasOperations, networkDirectory, unavailableItinerary, type NetworkEntry, type NetworkFeature,
  type NetworkTerrain, type ResortNetwork } from '../sim/resorts/resortNetwork.ts';
import { areaDescent, buildNetworkSector, buildNetworkTransfer, courseSelection, canModel } from '../sim/resorts/networkSector.ts';
import { isExploredArea, type BakedSectorSpec } from '../sim/resorts/sectorTypes.ts';
import { formatDisplaySectorName, formatDisplayTrailName } from '../sim/resorts/displayNames.ts';
import { resortStatusPage } from '../sim/resorts/importedResorts.ts';
import {
  formatElev,
  formatTemp,
  formatWind,
  type MountainConditionsSnapshot,
} from '../sim/MountainConditionsEngine.ts';
import type { UnitSystem } from '../sim/types.ts';
import { computeMountainZones } from '../sim/zoneComparison.ts';

const ns = 'http://www.w3.org/2000/svg';
function escapeZoneHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const operationLabel: Record<AtlasOperatingStatus, string> = {
  open: 'Resort reports open', closed: 'Resort reports closed', hold: 'Resort reports a hold', scheduled: 'Resort lists as scheduled',
};
function svgElement<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>) {
  const el = document.createElementNS(ns, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}
function reliefImage(network: ResortNetwork, terrain: NetworkTerrain) {
  const canvas = document.createElement('canvas');
  const [w,h] = network.size;
  canvas.width = Math.ceil(w / terrain.step); canvas.height = Math.ceil(h / terrain.step);
  const ctx = canvas.getContext('2d')!;
  const pixels = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const mx = (x + 0.5) * w / canvas.width, my = (y + 0.5) * h / canvas.height;
      const z = terrain.height(mx,my), dz = terrain.height(mx - 25, my - 25) - z;
      const shade = Math.max(-27, Math.min(40, dz * 1.35)) - (Math.floor(z/100) !== Math.floor((z+dz*0.8)/100) ? 12 : 0);
      const i = (y * canvas.width + x) * 4;
      pixels.data.set([78 + shade, 107 + shade, 108 + shade, 255], i);
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return svgElement('image', { href: canvas.toDataURL(), x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none' });
}

export class ResortNetworkMap {
  private network?: ResortNetwork;
  private terrain?: NetworkTerrain;
  private entries: NetworkEntry[] = [];
  private operations?: OperationsObservation;
  private operationsZone?: string;
  private statuses = new Map<NetworkEntry, AtlasOperatingStatus>();
  private selected?: NetworkEntry;
  private feature?: NetworkFeature;
  private paths = new Map<NetworkFeature, SVGPathElement>();
  private sector?: BakedSectorSpec;
  private defaultSectors = new Map<string, BakedSectorSpec>();
  private descentPath?: SVGPathElement;
  private rated = new Map<number, SVGPathElement[]>();
  private ratings: readonly TrailRideCondition[] = [];
  private ratingTime = '';
  private ratingSignature = '';
  private loadVersion = 0;
  private readonly labels = svgElement('g', { class: 'network-labels', 'aria-hidden': 'true' });
  private liftLabels: NetworkFeature[] = [];
  private resortId = '';
  private loading = false;
  private xywh = [0, 0, 1, 1];
  private limit = 24;
  private filter = 'all';
  private readonly svg: SVGSVGElement;
  private readonly mapFrame: HTMLElement;
  private readonly input: HTMLInputElement;
  private mapLoadDelayTimer: number | undefined;
  private readonly results: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly summary: HTMLElement;
  private readonly areas: HTMLElement;
  private readonly transfers: HTMLElement;
  private readonly zonesEl: HTMLElement;
  private readonly message: HTMLElement;
  private conditionsSnap?: MountainConditionsSnapshot;
  private units: UnitSystem = 'metric';
  private lastZonesSig = '';
  private zoneButtons: Array<{ lift: NetworkFeature; button: HTMLButtonElement }> = [];
  private areaButtons: Array<{
    area?: NonNullable<ResortNetwork['areas']>[number];
    lift?: NetworkFeature;
    defaultSector?: BakedSectorSpec;
    button: HTMLButtonElement;
  }> = [];
  private transferButtons: Array<{ id: string; name: string; button: HTMLButtonElement }> = [];

  constructor(private root: HTMLElement, private openSector: (spec: BakedSectorSpec) => Promise<void>) {
    root.innerHTML = `
      <div class="network-summary" aria-live="polite"></div>
      <div class="network-areas" hidden role="group" aria-labelledby="network-areas-label"></div>
      <div class="network-areas network-transfers" hidden role="group" aria-labelledby="network-transfers-label"></div>
      <div class="network-map-frame"><svg class="network-traces" aria-label="Resort terrain, ski runs and lifts"></svg>
        <span class="network-north" aria-label="North is up">↑ N</span>
        <div class="network-zoom"><button type="button" data-zoom="in" aria-label="Zoom in">+</button><button type="button" data-zoom="out" aria-label="Zoom out">−</button><button type="button" data-zoom="fit">Fit</button></div></div>
      <div class="network-key"><span>━ Unrated run</span><span>┄ Lift</span><span>▧ Piste area</span></div>
      <div class="network-condition-key" hidden></div>
      <section class="network-zones" hidden aria-labelledby="network-zones-label"></section>
      <details class="map-surface-key network-surface-key"><summary>Predicted snow surface</summary><ul>${surfaceKeyMarkup}</ul><p>Surface markings cover modeled runs. Other lines show mapped terrain.</p></details>
      <div class="network-search"><input type="search" name="q" autocomplete="off" spellcheck="false" aria-label="Find a run or lift" placeholder="Find a run or lift…"><select aria-label="Map feature type"><option value="all">All terrain</option><option value="run">Runs</option><option value="lift">Lifts</option></select></div>
      <div class="network-detail" hidden></div><div class="network-results" aria-label="Trail and lift directory"></div>
      <p class="network-message" role="status"></p>
      <footer class="network-footer"><a class="network-official" target="_blank" rel="noopener noreferrer">Official trail map ↗</a>
        <span>Routes from <a href="https://www.openskidata.org/" target="_blank" rel="noopener">OpenSkiData</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (<a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">ODbL</a>), <a href="https://openskimap.org/" target="_blank" rel="noopener">OpenSkiMap</a>, <a href="https://skimap.org/" target="_blank" rel="noopener">Skimap.org</a>, <a href="https://whosonfirst.org/" target="_blank" rel="noopener">Who’s On First</a>, © <a href="https://mapterhorn.com/" target="_blank" rel="noopener">Mapterhorn</a>. Relief from <a class="network-relief" target="_blank" rel="noopener">Terrain Tiles</a>.</span></footer>`;
    this.svg = root.querySelector('svg')!;
    this.mapFrame = root.querySelector('.network-map-frame')!;
    this.input = root.querySelector('input')!;
    this.summary = root.querySelector('.network-summary')!;
    this.areas = root.querySelector('.network-areas')!;
    this.transfers = root.querySelector('.network-transfers')!;
    this.zonesEl = root.querySelector('.network-zones')!;
    this.results = root.querySelector('.network-results')!;
    this.detail = root.querySelector('.network-detail')!;
    this.message = root.querySelector('.network-message')!;
    new ResizeObserver(() => { if (this.svg.clientWidth) this.drawLabels(); }).observe(this.svg);
    this.input.oninput = () => { this.limit = 24; this.renderList(); };
    this.input.onkeydown = (event) => {
      if (event.key === 'Escape' && this.input.value) {
        event.preventDefault();
        event.stopPropagation();
        this.input.value = '';
        this.limit = 24;
        this.renderList();
      } else if (event.key === 'ArrowDown') {
        const first = this.results.querySelector<HTMLButtonElement>('button.network-row');
        if (first) {
          event.preventDefault();
          first.focus();
        }
      } else if (event.key === 'Enter' && this.input.value.trim()) {
        const rows = this.results.querySelectorAll<HTMLButtonElement>('button.network-row');
        if (rows.length === 1) {
          event.preventDefault();
          rows[0].click();
        }
      }
    };
    this.results.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const items = [...this.results.querySelectorAll<HTMLButtonElement>('button')];
      const current = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
      const idx = current ? items.indexOf(current) : -1;
      if (idx === -1) return;
      if (event.key === 'ArrowDown') {
        const next = items[idx + 1];
        if (next) {
          event.preventDefault();
          next.focus();
        }
      } else {
        event.preventDefault();
        if (idx === 0) this.input.focus();
        else items[idx - 1].focus();
      }
    });
    root.querySelector('select')!.onchange = event => {
      this.filter = (event.target as HTMLSelectElement).value;
      this.select(undefined);
      this.drawLabels();
      for (const [f, p] of this.paths) p.style.display = this.filter === 'all' || (f.kind === 'lift' ? 'lift' : 'run') === this.filter ? '' : 'none';
      if (this.descentPath) this.descentPath.style.display = this.filter === 'lift' ? 'none' : '';
      this.limit = 24; this.renderList();
    };
    for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-zoom]')) btn.onclick = () => {
      if (!this.network) return;
      if (btn.dataset.zoom === 'fit') return this.fit();
      const [x,y,w,h] = this.xywh;
      const scale = btn.dataset.zoom === 'in' ? 0.6 : 1/0.6;
      this.view(x + w/2, y + h/2, w * scale, h * scale);
    };
    let drag: { x: number; y: number; extent: number[] } | undefined;
    let moved = false;
    this.svg.onpointerdown = e => { drag = { x:e.clientX, y:e.clientY, extent:[...this.xywh] }; moved = false; };
    this.svg.onpointermove = e => {
      if (!drag || !e.buttons) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!moved && Math.hypot(dx,dy) < 4) return;
      moved = true; this.svg.setPointerCapture(e.pointerId);
      const [x,y,w,h] = drag.extent;
      const scale = this.svg.getScreenCTM()?.a || 1;
      this.view(x + w/2 - dx/scale, y + h/2 - dy/scale, w,h);
    };
    this.svg.onpointerup = this.svg.onpointercancel = () => { drag = undefined; };
    this.svg.onclick = e => {
      if (moved) return;
      const id = (e.target as SVGElement).dataset.feature;
      const entry = id && this.entries.find(row => row.features.some(f => f.id === id));
      if (entry) this.select(entry, entry.features.find(f => f.id === id));
    };
  }

  setResort(id: string, officialUrl?: string) {
    if (this.resortId === id) return;
    this.resortId = id; this.loadVersion++;
    this.rated.clear(); this.liftLabels = [];
    this.network = this.terrain = undefined;
    this.operations = this.operationsZone = undefined;
    this.statuses.clear();
    this.entries = []; this.paths.clear(); this.svg.replaceChildren(); this.results.replaceChildren();
    this.areas.replaceChildren(); this.areas.hidden = true; this.areaButtons = [];
    this.transfers.replaceChildren(); this.transfers.hidden = true; this.transferButtons = [];
    this.zonesEl.replaceChildren(); this.zonesEl.hidden = true; this.zoneButtons = []; this.lastZonesSig = '';
    this.summary.textContent = this.message.textContent = this.input.value = '';
    delete this.root.dataset.loadError;
    this.detail.hidden = true; this.selected = this.feature = undefined;
    this.filter = 'all'; this.root.querySelector('select')!.value = 'all'; this.limit = 24;
    this.loading = false;
    window.clearTimeout(this.mapLoadDelayTimer);
    this.mapLoadDelayTimer = undefined;
    this.mapFrame.classList.remove('is-loading');
    this.mapFrame.removeAttribute('aria-busy');
    const official = this.root.querySelector<HTMLAnchorElement>('.network-official')!;
    official.hidden = !officialUrl; if (officialUrl) official.href = officialUrl;
    const relief = this.root.querySelector<HTMLAnchorElement>('.network-relief')!;
    relief.href = 'https://registry.opendata.aws/terrain-tiles/';
    relief.textContent = 'Terrain Tiles';
    if (!this.root.hidden && !this.root.closest('[hidden]')) void this.show();
  }

  public prefetch(): void {
    if (!this.resortId || this.network || this.loading) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void loadNetwork(this.resortId).catch(() => undefined);
  }

  async show() {
    if (!this.resortId || (this.network && this.terrain) || this.loading) return;
    const id = this.resortId, version = this.loadVersion;
    this.loading = true;
    delete this.root.dataset.loadError;
    this.summary.textContent = this.network ? 'Loading elevation data…' : 'Loading resort map…';
    window.clearTimeout(this.mapLoadDelayTimer);
    this.mapLoadDelayTimer = window.setTimeout(() => {
      if (version === this.loadVersion && this.loading) {
        this.mapFrame.classList.add('is-loading');
        this.mapFrame.setAttribute('aria-busy', 'true');
      }
    }, 200);
    try {
      let data = this.network;
      if (!data) {
        data = await loadNetwork(id);
        if (version !== this.loadVersion) return;
        this.network = data; this.entries = networkDirectory(data);
        this.statuses = matchAtlasOperations(this.entries, this.operations?.atlas);
        this.renderPaths(); this.fit(); this.renderList();
        const returns = data.areas?.filter(area => area.returnToLift).length ?? 0;
        const laps = returns ? `${returns} ${returns === 1 ? 'lift loop' : 'lift loops'} tested in the simulator.`
          : 'Explore mapped descents. A return to the lift still needs verification.';
        this.message.textContent = `${laps} Map snapshot ${data.snapshot}. Check the resort for today's openings.`;
      }
      const named = this.entries.filter(e => e.kind === 'run' && e.features.length && e.aliases.size).length;
      this.summary.textContent = `${named} mapped run names · ${data.features.filter(f => f.kind === 'lift').length} lift lines`;
      const terrain = await loadNetworkTerrain(data);
      if (version !== this.loadVersion) return;
      this.terrain = terrain; this.svg.prepend(reliefImage(data, terrain));
      if (data.terrainSource?.url.startsWith('https://')) {
        const relief = this.root.querySelector<HTMLAnchorElement>('.network-relief')!;
        relief.href = data.terrainSource.url;
        relief.textContent = data.terrainSource.name;
      }
      this.renderAreas(data);
      this.renderTransfers(data, terrain);
      this.renderZones();
      if (this.selected) this.drawDetails();
    } catch {
      if (version !== this.loadVersion) return;
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Retry';
      retry.onclick = () => { void this.show(); };
      if (!this.network) {
        this.root.dataset.loadError = 'true';
        this.summary.textContent = 'Could not load this resort map. ';
        this.summary.append(retry);
        const hint = document.createElement('span');
        hint.className = 'network-error-hint';
        hint.textContent = 'Switch to Simulation area to view modeled runs offline.';
        this.summary.append(hint);
      } else {
        delete this.root.dataset.loadError;
        this.summary.textContent = 'Elevation data unavailable. The trail map is still usable. ';
        this.summary.append(retry);
      }
    } finally {
      if (version === this.loadVersion) {
        this.loading = false;
        window.clearTimeout(this.mapLoadDelayTimer);
        this.mapLoadDelayTimer = undefined;
        this.mapFrame.classList.remove('is-loading');
        this.mapFrame.removeAttribute('aria-busy');
      }
    }
  }

  setOperations(operations: OperationsObservation | undefined, timeZone: string | undefined) {
    if (operations?.resortId !== this.resortId) operations = undefined;
    if (this.operations === operations && this.operationsZone === timeZone) return;
    this.operations = operations;
    this.operationsZone = timeZone;
    this.statuses = matchAtlasOperations(this.entries, operations?.atlas);
    this.renderOperationLabel();
  }

  private renderOperationLabel() {
    const label = this.detail.querySelector<HTMLElement>('[data-operator-status]');
    if (!label || !this.selected) return;
    label.hidden = !this.operationsZone;
    const status = this.statuses.get(this.selected);
    const time = status && this.operations && this.operationsZone && new Intl.DateTimeFormat('en-GB', {
      timeZone: this.operationsZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(this.operations.observedAt));
    label.textContent = status && time ? `${operationLabel[status]} · ${time} local` : 'Resort status unverified';
    const link = this.detail.querySelector<HTMLAnchorElement>('[data-operator-link]');
    if (link) link.hidden = Boolean(status && time);
  }

  private renderAreas(network: ResortNetwork) {
    this.areas.replaceChildren();
    this.areaButtons = [];
    const defaultSector = this.defaultSectors.get(network.resortId);
    const hasMatchingArea = Boolean(defaultSector && (network.areas ?? []).some(area => {
      const lift = network.features.find(feature => feature.id === area.liftId);
      if (!lift || !canModel(lift)) return false;
      return Boolean(
        (defaultSector.lift.sourceId && area.liftId === defaultSector.lift.sourceId)
        || defaultSector.podId === 'network-' + area.liftId
        || mapNameKey(defaultSector.podName) === mapNameKey(area.name)
        || (defaultSector.podId === network.resortId + '-default' && area.name === network.defaultArea)
        || mapNameKey(defaultSector.lift.name) === mapNameKey(displayName(lift)),
      );
    }));
    if (defaultSector && !hasMatchingArea && (network.areas?.length ?? 0) > 0) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = formatDisplaySectorName(defaultSector.podName);
      button.title = defaultSector.podName;
      button.setAttribute('aria-pressed', 'false');
      button.onclick = () => void this.simulate(() => defaultSector, button);
      this.areas.append(button);
      this.areaButtons.push({ defaultSector, button });
    }
    for (const area of network.areas ?? []) {
      const lift = network.features.find(feature => feature.id === area.liftId);
      if (!lift || !canModel(lift)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = formatDisplaySectorName(area.name);
      button.title = area.name;
      button.setAttribute('aria-pressed', 'false');
      button.onclick = () => void this.simulateFeature(lift, button);
      this.areas.append(button);
      this.areaButtons.push({ area, lift, button });
    }
    this.areas.hidden = !this.areas.childElementCount;
    if (this.areas.hidden) return;
    const label = document.createElement('span');
    label.id = 'network-areas-label';
    label.textContent = 'Simulate a mountain area';
    this.areas.prepend(label);
    this.syncActiveAreaButtons();
  }

  private renderTransfers(network: ResortNetwork, terrain: NetworkTerrain) {
    this.transfers.replaceChildren();
    this.transferButtons = [];
    if (!network.transfers?.length && !network.transferNotice) return;
    this.transfers.hidden = false;
    const label = document.createElement('span');
    label.id = 'network-transfers-label';
    label.textContent = 'Simulate a lift transfer';
    this.transfers.append(label);
    for (const transfer of network.transfers ?? []) {
      if (unavailableItinerary(network, transfer.id)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = formatDisplaySectorName(transfer.name);
      button.title = transfer.name;
      button.setAttribute('aria-pressed', 'false');
      button.onclick = () => void this.simulate(() => buildNetworkTransfer(network, terrain, transfer), button);
      this.transfers.append(button);
      this.transferButtons.push({ id: transfer.id, name: transfer.name, button });
    }
    this.syncActiveAreaButtons();
    if (network.transferNotice) {
      const note = document.createElement('p');
      note.textContent = network.transferNotice.text + ' ';
      const link = document.createElement('a');
      link.textContent = 'Official itinerary ↗';
      link.href = network.transferNotice.source;
      link.target = '_blank';
      link.rel = 'noopener';
      note.append(link);
      this.transfers.append(note);
      if (network.transferNotice.gaps?.length) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Missing connector details';
        const list = document.createElement('ul');
        for (const gap of network.transferNotice.gaps) {
          const item = document.createElement('li');
          const name = document.createElement('strong');
          name.textContent = gap.name;
          item.append(name, ' — ' + gap.evidenceNeeded);
          list.append(item);
        }
        details.append(summary, list);
        this.transfers.append(details);
      }
    }
  }

  setConditions(snap: MountainConditionsSnapshot, units: UnitSystem) {
    this.conditionsSnap = snap;
    this.units = units;
    if (this.network && this.terrain && this.network.resortId === snap.resort.id) {
      this.renderZones();
    }
  }

  private renderZones() {
    const network = this.network;
    const terrain = this.terrain;
    const snap = this.conditionsSnap;
    if (!network || !terrain || !snap || snap.resort.id !== network.resortId) {
      this.zonesEl.hidden = true;
      return;
    }
    const sig = `${network.resortId}|${this.units}|${Math.round(snap.selectedHour * 4)}|${Math.round(snap.currentPoint.baseTempC * 2)}|${Math.round(snap.currentPoint.summitWindKmh)}|${Math.round(snap.overrides.overnightFreshCm)}|${Math.round(snap.currentPoint.freezingLevelM / 40)}`;
    if (sig === this.lastZonesSig && this.zoneButtons.length > 0) {
      this.syncActiveAreaButtons();
      return;
    }
    this.lastZonesSig = sig;
    const zones = computeMountainZones(network, terrain, snap, 5);
    this.zonesEl.replaceChildren();
    this.zoneButtons = [];
    if (zones.length < 2) {
      this.zonesEl.hidden = true;
      return;
    }

    const head = document.createElement('div');
    head.className = 'network-zones-head';
    const title = document.createElement('h3');
    title.id = 'network-zones-label';
    title.textContent = 'Compare mountain zones';
    const freezeM = snap.currentPoint.freezingLevelM;
    const freezeNote = freezeM <= snap.resort.baseElevationM
      ? 'Freeze below base'
      : `Freeze ${formatElev(Math.round(freezeM), this.units)}`;
    const caption = document.createElement('span');
    caption.className = 'network-zones-sub';
    caption.textContent = `Summit ${formatWind(Math.round(snap.currentPoint.summitWindKmh), this.units)} · ${freezeNote}`;
    head.append(title, caption);

    const list = document.createElement('div');
    list.className = 'network-zones-list';
    const liftById = new Map(network.features.filter((f) => f.kind === 'lift').map((f) => [f.id, f]));

    for (const z of zones) {
      const lift = liftById.get(z.liftId);
      if (!lift) continue;
      const card = document.createElement('article');
      card.className = 'network-zone-card';
      card.dataset.zoneLift = z.liftId;
      const elevStr = `${formatElev(z.baseElevM, this.units)}–${formatElev(z.topElevM, this.units)}`;
      const dropStr = formatElev(z.verticalDropM, this.units);
      const tempStr = formatTemp(Math.round(z.tempC), this.units);
      const windStr = formatWind(z.windKmh, this.units);
      const windCls = z.windStatus === 'exposed' ? ' is-exposed' : z.windStatus === 'moderate' ? ' is-mod' : ' is-sheltered';
      card.innerHTML = `
        <div class="zone-card-top">
          <strong class="zone-card-name">${escapeZoneHtml(z.name)}</strong>
          <span class="zone-card-badges">
            ${z.isRecommended ? '<span class="zone-best-pill">★ Best now</span>' : ''}
            <span class="zone-score-pill is-${z.surfaceTier}">${z.zoneScore.toFixed(1)}</span>
            <button type="button" class="zone-sim-btn" aria-pressed="false" aria-label="Simulate ${escapeZoneHtml(z.name)} zone in 3D">Simulate</button>
          </span>
        </div>
        <div class="zone-card-metrics">
          <span class="zone-surface-pill is-${z.surfaceTier}">${escapeZoneHtml(z.surfaceLabel)}</span>
          <span>${escapeZoneHtml(tempStr)}</span>
          <span class="zone-wind-tag${windCls}">${z.windStatus === 'exposed' ? 'Windy ' : ''}${escapeZoneHtml(windStr)}</span>
          <span class="zone-aspect-tag">${escapeZoneHtml(z.aspect)}</span>
        </div>
        <div class="zone-card-meta">${escapeZoneHtml(elevStr)} · ${escapeZoneHtml(dropStr)} drop · ${escapeZoneHtml(z.whyTag)}</div>
      `;
      const btn = card.querySelector<HTMLButtonElement>('.zone-sim-btn')!;
      btn.onclick = () => {
        if (!btn.disabled) void this.simulateFeature(lift, btn);
      };
      list.append(card);
      this.zoneButtons.push({ lift, button: btn });
    }

    this.zonesEl.append(head, list);
    this.zonesEl.hidden = this.zoneButtons.length < 2;
    this.syncActiveAreaButtons();
  }

  private simulateFeature(feature: NetworkFeature, button: HTMLButtonElement) {
    const { network, terrain } = this;
    if (network && terrain) void this.simulate(() => buildNetworkSector(network, terrain, feature), button);
  }

  private async simulate(build: () => BakedSectorSpec, button: HTMLButtonElement) {
    const { loadVersion } = this;
    const controls = [...this.root.querySelectorAll<HTMLButtonElement>('.network-areas button, .network-transfers button, .network-zones button, .network-explore')];
    for (const control of controls) control.disabled = true;
    button.dataset.loading = 'true';
    button.setAttribute('aria-busy', 'true');
    try {
      await this.openSector(build());
    } catch {
      if (loadVersion === this.loadVersion) this.message.textContent = 'Could not open this simulation area. Try another mapped line.';
      if (button.isConnected) button.focus();
    } finally {
      delete button.dataset.loading;
      button.removeAttribute('aria-busy');
      for (const control of controls) control.disabled = false;
      this.syncActiveAreaButtons();
    }
  }

  private renderPaths() {
    this.svg.replaceChildren(); this.paths.clear();
    this.liftLabels = this.network!.features.filter(f => f.kind === 'lift' && f.name).sort((a,b) => {
      const length = (f: NetworkFeature) => { const line = f.paths[0], last = line[line.length-1]; return Math.hypot(last[0]-line[0][0],last[1]-line[0][1]); };
      return length(b) - length(a);
    });
    const ordered = [...this.network!.features].sort((a,b) => Number(b.area) - Number(a.area) || Number(a.kind === 'lift') - Number(b.kind === 'lift'));
    for (const f of ordered) {
      const d = f.paths.map(line => line.map(([x,y],i) => (i ? 'L' : 'M')+x+' '+y).join('') + (f.area ? 'Z' : '')).join('');
      const path = svgElement('path', { d, 'data-feature': f.id, 'data-kind': f.kind, 'fill-rule': 'evenodd', 'vector-effect':'non-scaling-stroke' });
      path.classList.toggle('is-area',f.area);
      const title = svgElement('title',{}); title.textContent = displayName(f);
      path.append(title); this.svg.append(path); this.paths.set(f,path);
    }
    this.svg.append(this.labels);
    this.linkRatings();
  }
  setArea(sector: BakedSectorSpec) {
    this.sector = sector;
    const learnedDefault = !isExploredArea(sector) && !sector.mappedTransfer && !this.defaultSectors.has(sector.resortId);
    if (!isExploredArea(sector) && !sector.mappedTransfer) {
      this.defaultSectors.set(sector.resortId, sector);
    }
    this.ratings = [];
    this.linkRatings();
    if (learnedDefault && this.network && this.terrain && this.network.resortId === sector.resortId) {
      this.renderAreas(this.network);
    } else {
      this.syncActiveAreaButtons();
    }
  }
  private syncActiveAreaButtons() {
    const sector = this.sector;
    const network = this.network;
    const sameResort = Boolean(sector && network && sector.resortId === network.resortId);
    const activeTransfer = sameResort && sector!.mappedTransfer
      ? this.transferButtons.find(t =>
        sector!.podId === 'network-' + t.id || mapNameKey(sector!.podName) === mapNameKey(t.name))
      : undefined;
    const activeArea = sameResort && !sector!.mappedTransfer
      ? this.areaButtons.find(a => a.defaultSector && sector!.podId === a.defaultSector.podId)
        ?? this.areaButtons.find(a => a.area && sector!.lift.sourceId && a.area.liftId === sector!.lift.sourceId)
        ?? this.areaButtons.find(a => a.area && sector!.podId === 'network-' + a.area.liftId)
        ?? this.areaButtons.find(a => a.area && mapNameKey(sector!.podName) === mapNameKey(a.area.name))
        ?? this.areaButtons.find(a => a.area && sector!.podId === network!.resortId + '-default' && a.area.name === network!.defaultArea)
        ?? this.areaButtons.find(a => a.lift && mapNameKey(sector!.lift.name) === mapNameKey(displayName(a.lift)))
      : undefined;
    for (const item of this.areaButtons) {
      const isActive = item === activeArea;
      item.button.setAttribute('aria-pressed', String(isActive));
      item.button.classList.toggle('is-active', isActive);
    }
    for (const item of this.transferButtons) {
      const isActive = item === activeTransfer;
      item.button.setAttribute('aria-pressed', String(isActive));
      item.button.classList.toggle('is-active', isActive);
    }
    for (const item of this.zoneButtons) {
      const isActive = Boolean(
        sameResort &&
        !sector!.mappedTransfer &&
        (
          (sector!.lift.sourceId && item.lift.id === sector!.lift.sourceId) ||
          sector!.podId === 'network-' + item.lift.id ||
          mapNameKey(sector!.lift.name) === mapNameKey(displayName(item.lift))
        ),
      );
      item.button.setAttribute('aria-pressed', String(isActive));
      item.button.classList.toggle('is-active', isActive);
      item.button.textContent = isActive ? 'Viewing' : 'Simulate';
      item.button.closest('.network-zone-card')?.classList.toggle('is-active', isActive);
    }
  }
  private linkRatings() {
    for (const paths of this.rated.values()) for (const path of paths) {
      delete path.dataset.rating;
      delete path.dataset.surface;
    }
    this.rated.clear(); this.ratingSignature = '';
    this.descentPath?.remove(); this.descentPath = undefined;
    const map = this.network, sector = this.sector;
    if (!map || !sector || sector.resortId !== map.resortId) return;
    const [south,west,north,east] = sector.bbox;
    const legacyPad = 0.003;
    sector.trails.forEach((trail, i) => {
      const paths: SVGPathElement[] = [];
      const area = map.areas?.find(row => row.descent?.id === trail.id);
      if (area) {
        const trace = areaDescent(map, area);
        const d = trace.paths[0].map(([x,y], j) => (j ? 'L' : 'M') + x + ' ' + y).join('');
        const path = svgElement('path', { d, 'data-course': trail.id, 'data-kind': 'run', 'vector-effect': 'non-scaling-stroke' });
        const title = svgElement('title', {}); title.textContent = trace.name; path.append(title);
        path.style.pointerEvents = 'none';
        path.style.display = this.filter === 'lift' ? 'none' : '';
        this.svg.insertBefore(path, this.labels);
        this.descentPath = path;
        paths.push(path);
      }
      const trailKey = mapNameKey(trail.name);
      const strippedKey = /^advanced\s+/i.test(trail.name) ? mapNameKey(trail.name.replace(/^advanced\s+/i, '')) : '';
      for (const [f,path] of this.paths) {
        if (f.kind !== 'run' || f.area) continue;
        const nameMatch = f.name.split(/,\s*/).some(n => {
          const k = mapNameKey(n);
          return k === trailKey || (Boolean(strippedKey) && k === strippedKey);
        });
        const sameLegacyRun = !sector.networkElevation && nameMatch &&
          f.paths[0].some(([x,y]) => {
            const lat = map.origin[1] - y / 111195, lon = map.origin[0] + x / map.metersPerDegreeLon;
            return lat >= south - legacyPad && lat <= north + legacyPad && lon >= west - legacyPad && lon <= east + legacyPad;
          });
        if (trail.id === f.id || sameLegacyRun) paths.push(path);
      }
      if (paths.length) this.rated.set(i,paths);
    });
    this.setRatings(this.ratings,this.ratingTime);
  }
  setRatings(ratings: readonly TrailRideCondition[], time: string) {
    this.ratings = ratings; this.ratingTime = time;
    const signature = time + ratings.map(r => r.trailIdx + ':' + r.tier + ':' + r.surface).join('|');
    if (signature === this.ratingSignature) return;
    this.ratingSignature = signature;
    const byIndex = new Map(ratings.map(r => [r.trailIdx, r]));
    for (const [index, paths] of this.rated) for (const path of paths) {
      const condition = byIndex.get(index);
      if (condition) path.dataset.rating = condition.tier;
      else delete path.dataset.rating;
      if (condition?.surface) {
        const key = surfaceCategory[condition.surface];
        path.dataset.surface = key;
        path.style.setProperty('--surface-color', SNOW_SURFACES[key].color);
        path.style.setProperty('--surface-dash', surfaceDash[key]);
      } else delete path.dataset.surface;
    }
    const key = this.root.querySelector<HTMLElement>('.network-condition-key')!;
    key.hidden = !this.rated.size || !ratings.length;
    this.root.querySelector<HTMLElement>('.network-surface-key')!.hidden = key.hidden;
    key.textContent = '';
    if (key.hidden) return;
    key.append(time + ' modeled: ');
    for (const [tier,text] of [['good','Good'],['warn','Caution'],['low','Poor']]) {
      const label = document.createElement('span'); label.dataset.rating = tier; label.textContent = '● ' + text; key.append(label);
    }
  }
  private drawLabels() {
    this.labels.replaceChildren();
    if (!this.network || this.filter === 'run' || !this.svg.clientWidth) return;
    const [vx,vy,vw,vh] = this.xywh;
    const scale = this.svg.getScreenCTM()?.a || 1;
    const occupied: Array<[number,number,number]> = [];
    for (const lift of this.liftLabels) {
      const line = lift.paths[0], a = line[0], b = line[line.length-1];
      const [x,y] = (a[2] ?? 0) > (b[2] ?? 0) ? a : b;
      const label = displayName(lift);
      const half = Math.min(105,label.length*2.6+2) / scale;
      if (x-half < vx || x+half > vx+vw || y < vy+26/scale || y > vy+vh-10/scale ||
          occupied.some(([px,py,pw])=>Math.abs(y-py)<23/scale && Math.abs(x-px)<pw+half+6/scale)) continue;
      const text = svgElement('text',{ x,y,'font-size':10/scale,'stroke-width':2.5/scale });
      text.textContent = label; this.labels.append(text); occupied.push([x,y,half]);
      if (occupied.length >= 5) break;
    }
  }
  private view(cx:number, cy:number, width:number, height:number) {
    if (!this.network) return;
    const [w,h] = this.network.size;
    const scale = Math.min(1.15, Math.max(0.025, Math.max(width/w,height/h)));
    const vw = w*scale, vh = h*scale;
    const x = Math.min(w-vw*0.4,Math.max(-vw*0.6,cx-vw/2)), y = Math.min(h-vh*0.4,Math.max(-vh*0.6,cy-vh/2));
    this.xywh = [x,y,vw,vh]; this.svg.setAttribute('viewBox',this.xywh.join(' ')); this.drawLabels();
  }
  private fit() {
    const [w,h] = this.network!.size; this.view(w/2,h/2,w*1.04,h*1.04);
  }
  private renderList() {
    const q = mapNameKey(this.input.value);
    const matches = this.entries.filter(e => (this.filter === 'all' || e.kind === this.filter) &&
      (!q || [e.name,...e.aliases,...e.zones].some(n => mapNameKey(n).includes(q))));
    this.results.replaceChildren();
    for (const entry of matches.slice(0,this.limit)) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'network-row';
      btn.setAttribute('aria-pressed', String(entry === this.selected));
      const label = document.createElement('span'); label.textContent = formatDisplayTrailName(entry.name); label.title = entry.name;
      const kind = document.createElement('small'); kind.textContent = entry.features.length ? entry.kind === 'lift' ? 'Lift' : 'Run' : 'Resort list';
      btn.append(label,kind); btn.onclick = () => this.select(entry); this.results.append(btn);
    }
    if (!matches.length) this.results.textContent = 'No matching runs or lifts.';
    if (matches.length > this.limit) {
      const more = document.createElement('button'); more.type = 'button'; more.className = 'network-more';
      more.textContent = `Show more (${matches.length - this.limit})`; more.onclick = () => { this.limit += 40; this.renderList(); };
      this.results.append(more);
    }
  }
  private select(entry?: NetworkEntry, feature?: NetworkFeature) {
    this.svg.querySelectorAll('.selected-route').forEach(p => p.classList.remove('selected-route'));
    this.selected = entry;
    this.feature = feature ?? entry?.features.find(f => this.network?.courses?.some(c => c.runId === f.id))
      ?? entry?.features.find(f => canModel(f)) ?? entry?.features[0];
    for (const f of entry?.features ?? []) this.paths.get(f)?.classList.add('selected-route');
    const course = this.network?.courses?.find(c => c.runId === this.feature?.id);
    if (course && this.network && this.terrain && courseSelection(this.network, this.terrain, this.feature!)?.playable) {
      const ids = new Set(course.sections.map(s => s.runId));
      for (const [f, path] of this.paths) if (ids.has(f.id)) path.classList.add('selected-route');
    }
    const restoreFocus = this.results.contains(document.activeElement);
    this.drawDetails(); this.renderList();
    if (restoreFocus) this.results.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  }
  private drawDetails() {
    const entry = this.selected, f = this.feature;
    this.detail.replaceChildren(); this.detail.hidden = !entry;
    if (!entry) return;
    const name = document.createElement('strong'); name.textContent = formatDisplayTrailName(entry.name); name.title = entry.name; this.detail.append(name);
    const operations = document.createElement('span'); operations.dataset.operatorStatus = '';
    this.detail.append(operations);
    const statusUrl = resortStatusPage(this.resortId);
    if (statusUrl) {
      const link = document.createElement('a');
      link.dataset.operatorLink = '';
      link.href = statusUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Check the resort’s lift and trail status';
      this.detail.append(link);
    }
    this.renderOperationLabel();
    const subtitle = document.createElement('span'); this.detail.append(subtitle);
    const zone = [...entry.zones].join(' / ');
    const survey = this.network?.operatorSurvey;
    const piste = entry.kind === 'run' && survey?.pistes.find(p => f ? p.sections.includes(f.id) : p.name === entry.name);
    if (survey && piste) {
      const source = document.createElement('a');
      source.href = survey.guide;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      source.textContent = [`Resort course · ${piste.level} · ${(piste.lengthM / 1000).toFixed(2)} km`,
        piste.dropM === undefined ? '' : `${piste.dropM} m vertical`].filter(Boolean).join(' · ');
      this.detail.append(source);
    }
    if (!f) { subtitle.textContent = [zone, 'Resort-listed · no matched map line. See the official trail map.'].filter(Boolean).join(' · '); return; }
    const line = f.paths[0];
    const source = linkedLiftRide(f);
    const timing = f.kind === 'lift' && canModel(f) ? liftTiming(this.resortId, displayName(f),
      acceptedLiftRideSec(f.rideSeconds, liftCableMeters(line), source?.source),
      { cableMeters: liftCableMeters(line, this.terrain), type: f.grade, source: source?.source }) : undefined;
    let gradeLabel = f.grade;
    if (f.kind === 'run' && this.sector && !this.sector.networkElevation && this.sector.resortId === this.resortId) {
      const targetPath = this.paths.get(f);
      if (targetPath) {
        for (const [trailIdx, paths] of this.rated) {
          if (paths.includes(targetPath)) {
            gradeLabel = this.sector.trails[trailIdx]?.difficulty ?? gradeLabel;
            break;
          }
        }
      }
    }
    subtitle.textContent = [zone, gradeLabel.replaceAll('_',' '), describeMapLine(f, this.terrain)].filter(Boolean).join(' · ');
    const review = this.network && this.terrain && courseSelection(this.network, this.terrain, f);
    if (review) {
      const link = document.createElement('a');
      link.href = review.source;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const coverage = document.createElement('span');
      coverage.textContent = review.text;
      this.detail.append(coverage);
      link.textContent = 'Operator course details';
      this.detail.append(link);
    }
    if (f.geometrySource) {
      const source = document.createElement('a');
      source.href = f.geometrySource;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      source.textContent = 'Mapped path source';
      this.detail.append(source);
    }
    if (f.ratingSource && !piste) {
      const link = document.createElement('a');
      link.href = f.ratingSource;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Resort slope guide';
      this.detail.append(link);
    }
    if (timing) {
      const labels: Record<LiftTiming['source'], string> = {
        estimated: 'Map-based estimate', recorded: 'Timed lift ride', published: 'Operator ride time',
        nominal: 'Nominal ride estimate', supplied: f.rideTimeSource === 'map' ? 'Mapped ride estimate' : 'Supplied ride time',
      };
      const seconds = timing.nominalRideSec;
      const label = `${labels[timing.source]} ≈ ${Math.floor(seconds / 60)}m ${seconds % 60}s`;
      if (source?.source === timing.source && seconds === f.rideSeconds) {
        const link = document.createElement('a');
        link.href = source.url;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = label;
        subtitle.append(' · ', link);
      } else {
        subtitle.append(' · ', label);
      }
    }
    const descent = f.kind === 'lift' && this.network?.areas?.find(area => area.liftId === f.id)?.descent;
    if (descent && descent.sections.length > 1) {
      const runs = new Map(this.network!.features.map(feature => [feature.id, feature]));
      const names = descent.sections.map(section => displayName(runs.get(section.runId)!));
      const itinerary = document.createElement('span');
      itinerary.dataset.descentSections = '';
      itinerary.textContent = 'Return route · ' + names.filter((value, i) => !i || names[i - 1] !== value).join(' → ');
      this.detail.append(itinerary);
    }
    if (entry.features.length > 1) {
      const segments = document.createElement('select'); segments.setAttribute('aria-label', 'Mapped section');
      entry.features.forEach((part,i) => segments.add(new Option(`Section ${i+1} · ${part.area ? 'area' : 'line'}`, part.id, false,part === f)));
      segments.onchange = () => this.select(entry,entry.features.find(p => p.id === segments.value)); this.detail.append(segments);
    }
    const focus = document.createElement('button'); focus.type = 'button'; focus.textContent = 'Locate';
    focus.onclick = () => {
      const course = this.network?.courses?.find(c => c.runId === f.id);
      const sectionIds = new Set(course?.sections.map(s => s.runId));
      const points = review?.playable ? this.network!.features.filter(s => sectionIds.has(s.id)).flatMap(s => s.paths[0]) : line;
      const xs = points.map(p=>p[0]), ys = points.map(p=>p[1]);
      this.view((Math.min(...xs)+Math.max(...xs))/2,(Math.min(...ys)+Math.max(...ys))/2,
        Math.max(150,Math.max(...xs)-Math.min(...xs))*1.4,Math.max(150,Math.max(...ys)-Math.min(...ys))*1.4);
    }; this.detail.append(focus);
    if (canModel(f) && this.terrain && review?.playable !== false) {
      const explore = document.createElement('button'); explore.type = 'button'; explore.textContent = review ? 'Ride mapped descent' : 'Simulate this area'; explore.className = 'network-explore';
      explore.onclick = () => this.simulateFeature(f, explore);
      this.detail.append(explore);
    }
  }
}
