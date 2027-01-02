import { ensureDailyOutlookForRegion, ensureTomorrowForRegion, ensureTomorrowForecast, fetchPublishedRegion, fetchPublishedWeather, getCachedPublishedWeather } from './sim/publishedWeather.ts';
import './style.css';
import './ui/mountain-atlas.css';
import * as THREE from 'three';
import { passDestinations } from './ui/PassDirectory.ts';
import { IS_HEAVENLY_BETA, IS_SITES_DEMO, liveWeatherAvailable } from './deployment.ts';
import type { AlpineAudio } from './audio/AlpineAudio.ts';
import type { MappedMountain } from './render/MappedMountain.ts';
import { AlpineAtmosphere } from './render/AlpineAtmosphere.ts';
import { AlpineCameraRig } from './render/AlpineCameraRig.ts';
import { BowlTerrainMesh } from './render/BowlTerrainMesh.ts';
import { DEFAULT_TERRAIN_LAYER } from './render/terrainLayers.ts';
import { InstancedMountainRenderer } from './render/InstancedMountainRenderer.ts';
import type { PostProcessingPipeline } from './render/PostProcessingPipeline.ts';
import { computeActiveWeatherDeltas, type MountainConditionsSnapshot } from './sim/MountainConditionsEngine.ts';
import {
  getCachedLiveResortWeather,
  LIVE_CACHE_TTL_MS,
  projectLiveFeedToDay,
  type LiveResortWeatherPayload,
} from './sim/liveResortFeed.ts';
import { fetchLiveModelStatus, subscribeModelStatus } from './sim/liveCalibration.ts';
import { HEAVENLY_TAHOE_PROFILE } from './sim/resorts/heavenlyTahoe.ts';
import { isExploredArea, type BakedSectorSpec } from './sim/resorts/sectorTypes.ts';
import { loadBakedSectorSpec } from './sim/resorts/sectorLoader.ts';
import type { NetworkFeature } from './sim/resorts/resortNetwork.ts';
import { ResortSectorTerrain, loadResortSectorTerrain } from './sim/ResortSectorTerrain.ts';
import { SECONDS_PER_RESORT_HOUR, SIMULATION_SPEEDS, getSkierCategory, SkierSimulation } from './sim/SkierSimulation.ts';
import { getComparisonRegionForResort, getComparisonResorts, getResortProfile } from './sim/resorts/resortRegistry.ts';
import type { ClickTool, ForecastDay, GroomingMode, OverlayMode, PerformanceMode, RegionId, RiderProfile, UnitSystem, WeatherOverrides } from './sim/types.ts';
import { applyCompareShareParams, buildSimUrlSearch, parseSimUrlState } from './sim/urlState.ts';
import { loadUserPreferences, saveUserPreferencesPatch, toggleSavedResort } from './sim/userPreferences.ts';
import { AlpineHud } from './ui/AlpineHud.ts';
import { showUndoToast } from './ui/UndoToast.ts';

const FAST_MODE_RIDERS = 160;

type NetworkMods = {
  resortNetwork: typeof import('./sim/resorts/resortNetwork.ts');
  networkSector: typeof import('./sim/resorts/networkSector.ts');
};
let cachedNetworkMods: NetworkMods | undefined;
let networkModsPromise: Promise<NetworkMods> | undefined;
function loadNetworkMods(): Promise<NetworkMods> {
  if (cachedNetworkMods) return Promise.resolve(cachedNetworkMods);
  if (!networkModsPromise) {
    networkModsPromise = Promise.all([
      import('./sim/resorts/resortNetwork.ts'),
      import('./sim/resorts/networkSector.ts'),
    ]).then(([resortNetwork, networkSector]) => {
      cachedNetworkMods = { resortNetwork, networkSector };
      return cachedNetworkMods;
    }).catch(err => {
      networkModsPromise = undefined;
      throw err;
    });
  }
  return networkModsPromise;
}

async function loadOpeningSector(resortId: string, area?: string) {
  let notice: { text: string; retryUrl?: string } | undefined;
  if (area) {
    try {
      const { resortNetwork, networkSector } = await loadNetworkMods();
      const map = await resortNetwork.loadNetwork(resortId);
      const unavailable = resortNetwork.unavailableItinerary(map, area);
      if (unavailable) {
        notice = { text: unavailable.text + ' The default area is open.' };
      } else {
        const feature = map.features.find(item => item.id === area);
        const transfer = map.transfers?.find(item => item.id === area);
        if (!feature && !transfer) throw new Error('Unknown mapped area');
        const relief = await resortNetwork.loadNetworkTerrain(map);
        const spec = transfer
          ? networkSector.buildNetworkTransfer(map, relief, transfer)
          : networkSector.buildNetworkSector(map, relief, feature!);
        return { sector: new ResortSectorTerrain(spec), selectedTrail: spec.trails[0]?.id === area, notice };
      }
    } catch {
      notice = { text: 'This mapped area is unavailable. The original lift area is open.', retryUrl: window.location.href };
    }
  }
  return { sector: await loadResortSectorTerrain(resortId), selectedTrail: false, notice };
}

export async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('alpine-canvas') as HTMLCanvasElement;
  canvas.setAttribute('role', 'main');
  const hudRoot = document.getElementById('hud-root') as HTMLElement;
  const bootSplash = document.getElementById('boot-splash');
  const bootStatusEl = document.getElementById('boot-status');
  const urlInit = parseSimUrlState(window.location.search);
  const savedPrefs = loadUserPreferences();
  const initialResortId = urlInit.resort ?? savedPrefs.homeResortId ?? HEAVENLY_TAHOE_PROFILE.id;
  const requestedId = new URLSearchParams(window.location.search).get('resort');
  const initialCompareRegion = urlInit.compare;
  let directoryEntry = !IS_SITES_DEMO && !IS_HEAVENLY_BETA && !urlInit.resort && requestedId && passDestinations.has(requestedId)
    ? requestedId : undefined;
  let followLiveClock = urlInit.hour === undefined;
  const initialLiveEligible = !IS_SITES_DEMO && (!urlInit.wx || urlInit.wx === 'live') && !urlInit.weather && liveWeatherAvailable(initialResortId);
  const initialResortProfile = getResortProfile(initialResortId);
  const initialRegionId: RegionId = initialResortProfile.regionId ?? 'lake_tahoe';
  // Start only the active resort's live forecast fetch in parallel with sector & 3D asset boot
  // so cold startup doesn't contend with peer-resort fetches.
  const prefetchedInitialFeed = initialLiveEligible
    ? fetchPublishedWeather(initialResortProfile)
    : undefined;
  const setBootStatus = (msg: string): void => {
    if (bootStatusEl) bootStatusEl.textContent = msg;
  };
  const dismissBootSplash = (): void => {
    if (!bootSplash || bootSplash.classList.contains('is-hidden')) return;
    bootSplash.classList.add('is-hidden');
    window.setTimeout(() => bootSplash.remove(), 340);
  };

  // Start loading the opening sector in parallel with WebGL context initialization.
  setBootStatus('Loading resort terrain and lifts…');
  const openingPromise = loadOpeningSector(initialResortId, urlInit.area);

  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
  let viewportWidth = hudRoot.clientWidth;
  let viewportHeight = hudRoot.clientHeight;
  renderer.setSize(viewportWidth, viewportHeight, false);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.02;

  const opening = await openingPromise;
  setBootStatus('Preparing snow and riders…');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(48, viewportWidth / viewportHeight, 0.8, 2200);
  let postPipeline: PostProcessingPipeline | undefined;
  let postPipelinePromise: Promise<PostProcessingPipeline> | undefined;
  const ensurePostPipeline = (): Promise<PostProcessingPipeline> => {
    if (postPipeline) return Promise.resolve(postPipeline);
    if (!postPipelinePromise) {
      postPipelinePromise = import('./render/PostProcessingPipeline.ts').then(({ PostProcessingPipeline: Ctor }) => {
        const instance = new Ctor(renderer, scene, camera);
        instance.setPixelRatio(scenePixelRatio());
        instance.resize(viewportWidth, viewportHeight);
        instance.setCloudGrade(sim.conditions.snapshot.currentPoint.cloudCover, isNight);
        postPipeline = instance;
        if (renderEnabled && urlSyncReady && activePerformanceMode === 'high') {
          markSceneDirty();
          renderSceneFrame();
        }
        return instance;
      }).catch(err => {
        postPipelinePromise = undefined;
        throw err;
      });
    }
    return postPipelinePromise;
  };

  const atmosphere = new AlpineAtmosphere(scene, renderer);
  const sim = new SkierSimulation({
    resort: getResortProfile(opening.sector.spec.resortId), sector: opening.sector,
    skierCount: savedPrefs.performanceMode === 'fast' ? FAST_MODE_RIDERS : undefined,
  });

  const terrain = new BowlTerrainMesh(sim.snowField, sim.conditions, opening.sector);
  scene.add(terrain.mesh);

  const mountainRenderer = new InstancedMountainRenderer(scene);
  await mountainRenderer.loadAssets(opening.sector);

  // A measured local sector can open immediately, even on a slow map connection.
  let landscape: MappedMountain | undefined;
  let landscapeRequest: { id: string } | undefined;
  let pickedLine: NetworkFeature | undefined;
  let northUp = false;
  const openWholeOnArrival = new URLSearchParams(location.search).get('view') === 'mountain';
  const cameraRig = new AlpineCameraRig(camera, canvas);
  let audio: AlpineAudio | undefined;
  let audioPromise: Promise<AlpineAudio> | undefined;
  let audioPaused = true;
  const setAudioRenderPaused = (paused: boolean): void => {
    audioPaused = paused;
    audio?.setRenderPaused(paused);
  };
  const toggleAudioMute = (): void => {
    if (audio) {
      hud.setMuted(audio.toggleMute());
      return;
    }
    if (!audioPromise) {
      audioPromise = import('./audio/AlpineAudio.ts').then(({ AlpineAudio }) => {
        const instance = new AlpineAudio();
        instance.setRenderPaused(audioPaused);
        audio = instance;
        return instance;
      }).catch(err => {
        audioPromise = undefined;
        throw err;
      });
    }
    void audioPromise.then(instance => hud.setMuted(instance.toggleMute())).catch(() => hud.setMuted(true));
  };

  let clickTool: ClickTool = 'inspect';
  let activeUnits: UnitSystem = 'metric';
  let activePerformanceMode: PerformanceMode = 'balanced';
  let activeMaxDpr = 1.6;
  let frameCounter = 0;
  let isNight = false;
  let planningOverlayMode: OverlayMode = DEFAULT_TERRAIN_LAYER;
  type PlaybackMode = 'paused' | 'day' | 'ride';
  let playback: PlaybackMode = 'paused';
  let elapsedPlaySeconds = 0;
  let renderEnabled = true;
  let selectedTrailIdx = -1;
  let fpsSmoothed = 60;
  let rafId = 0;
  let lastTime = performance.now();
  let animateFrame: FrameRequestCallback | null = null;
  let liveModeActive = !IS_SITES_DEMO;
  let selectedForecastDay: ForecastDay = urlInit.day ?? 'today';
  let userChoseForecastDay = urlInit.day !== undefined;
  let activeWeatherDeltas: Partial<WeatherOverrides> | null = null;
  let liveRequestSeq = 0;
  let fiveDayReqSeq = 0;
  let savedCompareReqSeq = 0;
  let pendingActiveLiveSeq: number | null = null;
  const pendingRegionalFeeds = new Map<RegionId, Promise<Record<string, LiveResortWeatherPayload>>>();
  const baseLiveFeeds: Record<string, LiveResortWeatherPayload> = {};
  const liveFeedsMap: Record<string, LiveResortWeatherPayload> = {};
  let hud!: AlpineHud;
  let urlSyncReady = false;
  let pausedDirtyFrames = 6;
  const markSceneDirty = (): void => { pausedDirtyFrames = Math.max(pausedDirtyFrames, 4); };

  const getShareUrl = (includeClockHour = !followLiveClock): URL => {
    const url = new URL(window.location.href);
    const snap = sim.conditions.snapshot;
    url.search = buildSimUrlSearch(
      {
        resort: sim.conditions.resort.id,
        area: sim.sectorTerrain && isExploredArea(sim.sectorTerrain.spec) ? sim.sectorTerrain.spec.podId.slice(8) : undefined,
        profile: hud.getRiderProfile(),
        hour: includeClockHour ? sim.conditions.selectedHour : undefined,
        day: liveModeActive && selectedForecastDay === 'tomorrow' ? 'tomorrow' : undefined,
        wx: liveModeActive && liveWeatherAvailable(snap.resort.id) && !snap.weatherEdited ? 'live' : snap.scenarioId,
        crowd: Math.round(sim.conditions.crowdFactor * 280),
        mix: sim.skillMix,
        weather: snap.weatherEdited
          ? { inputs: snap.overrides, season: snap.season, observation: snap.weatherObservation }
          : undefined,
      },
      window.location.search,
    );
    if (cameraRig.getMode() === 'whole_resort') url.searchParams.set('view', 'mountain');
    else url.searchParams.delete('view');
    return url;
  };

  const syncUrlToHistory = (): void => {
    if (!urlSyncReady || directoryEntry) return;
    const url = getShareUrl(!followLiveClock);
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
  };

  const rideTrailIndex = (): number => selectedTrailIdx >= 0 ? selectedTrailIdx : sim.getStarterTrailIndex();

  const refreshTrailMapHud = (): void => {
    hud.setRideTrail(sim.sectorTerrain?.trailSummaries[rideTrailIndex()]?.name);
    const focus = cameraRig.getLookFocusXZ(sim);
    const activeIdx = selectedTrailIdx >= 0 ? selectedTrailIdx : focus.trailIdx;
    const tele = activeIdx >= 0 ? sim.getTrailTelemetry(activeIdx) : null;
    hud.updateTrailMapFocus(
      selectedTrailIdx,
      focus.trailIdx,
      focus.x,
      focus.z,
      tele,
      sim.agents,
      sim.selectedSkierId,
      focus.camX,
      focus.camZ,
    );
  };

  const syncAllConditionsToRender = (snap: MountainConditionsSnapshot): void => {
    markSceneDirty();
    if (renderEnabled) {
      atmosphere.applyConditions(snap, isNight);
      renderer.shadowMap.needsUpdate = true;
      terrain.setSunDirection(atmosphere.sunDirection);
      const windRelRad =
        (((snap.currentPoint.windDirectionDeg ?? 235) - snap.resort.downhillCompassBearingDeg) * Math.PI) / 180;
      terrain.setWindVector(Math.sin(windRelRad), -Math.cos(windRelRad), snap.currentPoint.summitWindKmh);
      terrain.setNightFactor(isNight ? 1.0 : 0.0);
      terrain.setWeatherUniforms(snap.freezingLevelLocalY, snap.currentPoint.cloudCover, snap.baseDepthCm);
      terrain.setElevationUniforms(
        snap.resort.baseElevationM,
        snap.resort.summitElevationM,
        activeUnits === 'imperial',
      );
      postPipeline?.setCloudGrade(snap.currentPoint.cloudCover, isNight);
      terrain.syncTextures(0, true);
    }
    hud.applyConditions(snap);
    sim.snowField.recomputeStats();
    hud.updateTelemetry(sim.getTelemetry(), fpsSmoothed, sim.lift.singlesLineOpen);
    hud.syncTrailMapGrooming((idx) => sim.conditions.isTrailGroomed(idx));
    hud.updateTrailConditionDots(sim.getAllTrailConditionTiers());
    refreshTrailMapHud();
  };

  const seekResortTime = (hour: number, realign = false): void => {
    // Commit the exact pre-seek time before saving the old crowd under its clock.
    flushDayClock();
    if (realign || hour !== sim.conditions.selectedHour) mountainRenderer.clearRiderEffects();
    syncAllConditionsToRender(sim.seekTimeOfDay(hour, isNight, realign));
  };

  const resortClockHour = () => Math.min(16, sim.conditions.selectedHour + elapsedPlaySeconds / SECONDS_PER_RESORT_HOUR);

  const flushDayClock = (): void => {
    if (elapsedPlaySeconds === 0) return;
    const hour = resortClockHour();
    elapsedPlaySeconds = 0;
    const keepWear = hour < 16 && sim.conditions.snapshot.currentPoint.snowfallCmHr < 1.5;
    syncAllConditionsToRender(sim.setTimeOfDay(hour, isNight, keepWear));
  };

  const setPlayback = (mode: PlaybackMode): void => {
    if (playback !== 'paused' && playback !== mode) flushDayClock();
    if (mode !== 'paused') {
      followLiveClock = false;
      if (playback === 'paused') lastTime = performance.now();
    }
    playback = mode;
    sim.setTimelinePaused(mode === 'paused');
    hud.setPlayingDay(mode !== 'paused');
    setAudioRenderPaused(!renderEnabled || mode === 'paused');
    if (mode !== 'paused' && animateFrame && rafId === 0) rafId = requestAnimationFrame(animateFrame);
  };

  const renderSceneFrame = (): void => {
    if (landscape && cameraRig.getMode() === 'whole_resort') {
      renderer.render(landscape.scene, camera);
      updateStationLabels();
    } else if (activePerformanceMode === 'high' && postPipeline) {
      postPipeline.render(sim.simTime);
    } else {
      renderer.render(scene, camera);
    }
  };

  // Limit fill cost on large high-density canvases. Text and controls stay at native resolution.
  const scenePixelRatio = (width = viewportWidth, height = viewportHeight) => {
    const fillLimit = activePerformanceMode === 'balanced'
      ? Math.max(1, Math.sqrt(1_600_000 / Math.max(1, width * height))) : Infinity;
    return Math.min(window.devicePixelRatio || 1, activeMaxDpr, fillLimit);
  };

  const applyPerformanceMode = (mode: PerformanceMode): void => {
    activePerformanceMode = mode;
    activeMaxDpr = mode === 'fast' ? 1.0 : mode === 'balanced' ? 1.6 : 2.0;
    const dpr = scenePixelRatio();
    renderer.setPixelRatio(dpr);
    postPipeline?.setPixelRatio(dpr);
    if (mode === 'high') void ensurePostPipeline();
    atmosphere.setPerformanceQuality(mode);
    mountainRenderer.setRiderCastShadows(mode === 'high');
    (terrain.mesh.material as THREE.Material).needsUpdate = true;
    if (mode === 'fast' && sim.targetSkierCount > FAST_MODE_RIDERS) {
      if (sim.isPlayerRiding()) exitRideSelfMode(true);
      // Graphics quality limits animated riders without changing the published crowd forecast.
      sim.spawnPopulation(FAST_MODE_RIDERS, sim.skillMix);
      hud.setCrowdCountUi(FAST_MODE_RIDERS);
    }
    hud.setPerformanceModeUi(mode);
    if (renderEnabled && urlSyncReady) renderSceneFrame();
  };

  const setRenderActive = (enabled: boolean): void => {
    if (renderEnabled === enabled) return;
    renderEnabled = enabled;
    hud.setRenderEnabled(enabled);
    canvas.style.display = enabled ? 'block' : 'none';
    if (!enabled) {
      if (sim.isPlayerRiding()) exitRideSelfMode(true);
      setPlayback('paused');
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      return;
    }

    setAudioRenderPaused(playback === 'paused');
    syncAllConditionsToRender(sim.conditions.snapshot);
    renderSceneFrame();
    lastTime = performance.now();
    if (rafId === 0 && animateFrame) {
      rafId = requestAnimationFrame(animateFrame);
    }
  };

  const recordRecentResort = (resortId: string): void => {
    try {
      localStorage.setItem('alpine.last-resort', resortId);
      const raw: unknown = JSON.parse(localStorage.getItem('alpine.recent-resorts') ?? '[]');
      const list = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v !== resortId) : [];
      localStorage.setItem('alpine.recent-resorts', JSON.stringify([resortId, ...list].slice(0, 4)));
    } catch { /* Private browsing. */ }
  };

  const syncTomorrowPreviewForActive = (): void => {
    const raw = baseLiveFeeds[sim.conditions.resort.id];
    const t = raw?.tomorrow;
    if (!t?.hourlySlots?.length) {
      hud.setTomorrowPreview(null);
      return;
    }
    const morning = t.hourlySlots[1] ?? t.hourlySlots[0];
    hud.setTomorrowPreview({
      forecastDate: t.forecastDate,
      freshSnowCm: t.openingSnowpack.freshSnowCm,
      morningBaseTempC: morning.baseTempC,
      windKmh: morning.summitWindKmh,
    });
  };

  const syncHudLiveFeeds = (): void => {
    for (const [id, raw] of Object.entries(baseLiveFeeds)) {
      liveFeedsMap[id] = projectLiveFeedToDay(raw, selectedForecastDay);
    }
    hud.setLiveFeedsMap({ ...liveFeedsMap });
  };

  const updateLiveFeeds = (feeds: Record<string, LiveResortWeatherPayload>): void => {
    let changed = false;
    for (const [id, feed] of Object.entries(feeds)) {
      const previous = baseLiveFeeds[id];
      if (previous &&
          (previous.fetchedAtMs > feed.fetchedAtMs ||
            (previous.fetchedAtMs === feed.fetchedAtMs &&
              previous.isStaleFallback === feed.isStaleFallback &&
              (!feed.tomorrow || Boolean(previous.tomorrow))))) {
        continue;
      }
      const merged = (!feed.tomorrow && previous?.tomorrow && previous.forecastDate === feed.forecastDate)
        ? { ...feed, tomorrow: previous.tomorrow }
        : feed;
      baseLiveFeeds[id] = merged;
      liveFeedsMap[id] = projectLiveFeedToDay(merged, selectedForecastDay);
      changed = true;
    }
    if (changed) {
      hud.setLiveFeedsMap({ ...liveFeedsMap });
      syncTomorrowPreviewForActive();
    }
  };

  const loadRegionLiveFeeds = (regionId: RegionId, forceRefresh: boolean) => {
    const resorts = getComparisonResorts(regionId).filter(resort => liveWeatherAvailable(resort.id));
    if (forceRefresh) return fetchPublishedRegion(resorts, true);
    const pending = pendingRegionalFeeds.get(regionId);
    if (pending) return pending;
    const request = fetchPublishedRegion(resorts)
      .finally(() => pendingRegionalFeeds.delete(regionId));
    pendingRegionalFeeds.set(regionId, request);
    return request;
  };

  const applyCurrentLiveFeed = (rawFeed: LiveResortWeatherPayload, forceDayHour?: number): void => {
    const currentFeed = sim.conditions.liveFeed;
    const resort = sim.conditions.resort;
    // Evening default: after 16:00 local resort time (when lifts are closing/closed) with no pinned ?hour=,
    // automatically show Tomorrow at 09:00 so skiers immediately plan the next day's riding.
    const shouldAutoTomorrow =
      followLiveClock &&
      !userChoseForecastDay &&
      !currentFeed &&
      selectedForecastDay === 'today' &&
      rawFeed.localHour >= 16;
    if (shouldAutoTomorrow) {
      if (rawFeed.tomorrow?.hourlySlots?.length) {
        selectedForecastDay = 'tomorrow';
        syncHudLiveFeeds();
        forceDayHour = 9.0;
      } else if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        const autoResortId = resort.id;
        void ensureTomorrowForecast(resort, rawFeed).then((enriched) => {
          if (!enriched.tomorrow?.hourlySlots?.length) return;
          updateLiveFeeds({ [autoResortId]: enriched });
          if (
            liveModeActive &&
            followLiveClock &&
            !userChoseForecastDay &&
            sim.conditions.resort.id === autoResortId &&
            selectedForecastDay === 'today'
          ) {
            selectedForecastDay = 'tomorrow';
            syncHudLiveFeeds();
            applyCurrentLiveFeed(enriched, 9.0);
          }
        }).catch(() => undefined);
      }
    } else if (
      selectedForecastDay === 'tomorrow' &&
      !rawFeed.tomorrow?.hourlySlots?.length &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    ) {
      const targetResortId = resort.id;
      void ensureTomorrowForecast(resort, rawFeed).then((enriched) => {
        if (!enriched.tomorrow?.hourlySlots?.length) return;
        updateLiveFeeds({ [targetResortId]: enriched });
        if (liveModeActive && selectedForecastDay === 'tomorrow' && sim.conditions.resort.id === targetResortId) {
          applyCurrentLiveFeed(enriched, 9.0);
        }
      }).catch(() => undefined);
    }

    const projected = projectLiveFeedToDay(rawFeed, selectedForecastDay);
    const projectedDay: ForecastDay = projected.targetDay ?? 'today';
    const currentDay: ForecastDay = currentFeed?.targetDay ?? 'today';
    if (
      forceDayHour === undefined &&
      !sim.conditions.snapshot.weatherEdited &&
      !activeWeatherDeltas &&
      currentFeed?.resortId === projected.resortId &&
      currentFeed?.fetchedAtMs === projected.fetchedAtMs &&
      currentFeed.isStaleFallback === projected.isStaleFallback &&
      currentDay === projectedDay
    ) {
      return;
    }
    // The first live observation can set the hour. Refreshes keep the current timeline position.
    const hour = forceDayHour ?? (followLiveClock && !currentFeed ? undefined : sim.conditions.selectedHour);
    const previousHour = sim.conditions.selectedHour;
    let snap = sim.setLiveFeed(projected, hour);
    if (activeWeatherDeltas && Object.keys(activeWeatherDeltas).length > 0) {
      const o = snap.overrides;
      const d = activeWeatherDeltas;
      snap = sim.setWeatherOverrides({
        settledBaseCm: o.settledBaseCm + (d.settledBaseCm ?? 0),
        overnightFreshCm: o.overnightFreshCm + (d.overnightFreshCm ?? 0),
        basePeakTempC: o.basePeakTempC + (d.basePeakTempC ?? 0),
        summitWindKmh: o.summitWindKmh + (d.summitWindKmh ?? 0),
        snowfallCmHr: o.snowfallCmHr + (d.snowfallCmHr ?? 0),
        rainMmHr: (o.rainMmHr ?? 0) + (d.rainMmHr ?? 0),
        cloudCover: o.cloudCover + (d.cloudCover ?? 0),
      });
    }
    hud.setForecastDayUi(projectedDay, false);
    syncTomorrowPreviewForActive();
    if (snap.selectedHour !== previousHour) seekResortTime(snap.selectedHour, true);
    else syncAllConditionsToRender(snap);
    syncUrlToHistory();
  };

  const ensureRegionLiveFeed = async (regionId: RegionId): Promise<void> => {
    if (!liveModeActive) return;
    try {
      const feeds = await loadRegionLiveFeeds(regionId, false);
      updateLiveFeeds(feeds);
      if (selectedForecastDay === 'tomorrow') {
        const resorts = getComparisonResorts(regionId).filter(resort => liveWeatherAvailable(resort.id));
        const enriched = await ensureTomorrowForRegion(resorts, baseLiveFeeds);
        if (Object.keys(enriched).length > 0) updateLiveFeeds(enriched);
      }
    } catch {
      // Unavailable comparison feeds fall back to preset conditions.
    }
  };

  const applyLiveForActiveResort = async (forceRefresh = false): Promise<void> => {
    const reqSeq = ++liveRequestSeq;
    const targetResort = sim.conditions.resort;
    if (!liveWeatherAvailable(targetResort.id)) {
      pendingActiveLiveSeq = null;
      hud.setLiveStatusMessage(null);
      return;
    }
    pendingActiveLiveSeq = reqSeq;
    const regionId = getComparisonRegionForResort(targetResort);
    const stillCurrent = () => liveModeActive && reqSeq === liveRequestSeq && sim.conditions.resort.id === targetResort.id;
    const showLoading = forceRefresh || !baseLiveFeeds[targetResort.id];
    if (showLoading) hud.setLiveStatusMessage(`Syncing ${targetResort.shortName}…`, true);

    try {
      // Fetch the active resort first so cold boot and single-resort refreshes don't wait on peer resorts.
      const activeFeed = await fetchPublishedWeather(targetResort, forceRefresh);
      updateLiveFeeds({ [targetResort.id]: activeFeed });
      if (!stillCurrent()) return;
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      hud.setOfflineState(isOffline);
      hud.setLiveStatusMessage(isOffline ? 'Offline · using cached forecast' : null);
      applyCurrentLiveFeed(baseLiveFeeds[targetResort.id] ?? activeFeed);
      // Warm peer resorts in the same comparison region in the background when online.
      if (!isOffline) {
        if (!activeFeed.dailyOutlook || activeFeed.dailyOutlook.length < 3) {
          void ensureDailyOutlookForRegion([targetResort], baseLiveFeeds).then((enriched) => {
            if (Object.keys(enriched).length > 0) updateLiveFeeds(enriched);
          }).catch(() => undefined);
        }
        void loadRegionLiveFeeds(regionId, forceRefresh).then((feeds) => {
          updateLiveFeeds(feeds);
          if (selectedForecastDay === 'tomorrow') {
            const peers = getComparisonResorts(regionId).filter(r => liveWeatherAvailable(r.id));
            void ensureTomorrowForRegion(peers, baseLiveFeeds).then((enriched) => {
              if (Object.keys(enriched).length > 0) updateLiveFeeds(enriched);
            }).catch(() => undefined);
          }
        }).catch(() => undefined);
      }
    } catch {
      if (!stillCurrent()) return;
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      hud.setOfflineState(isOffline);
      const cachedFallback =
        baseLiveFeeds[targetResort.id] ??
        (sim.conditions.liveFeed?.resortId === targetResort.id ? sim.conditions.liveFeed : undefined) ??
        getCachedPublishedWeather(targetResort.id) ??
        getCachedLiveResortWeather(targetResort.id) ??
        undefined;
      if (cachedFallback) {
        const stale = cachedFallback.isStaleFallback ? cachedFallback : { ...cachedFallback, isStaleFallback: true };
        updateLiveFeeds({ [targetResort.id]: stale });
        hud.setLiveStatusMessage(isOffline ? 'Offline · using cached forecast' : 'Live refresh failed · using cached forecast');
        applyCurrentLiveFeed(stale);
      } else {
        hud.setLiveStatusMessage(isOffline ? 'Offline · forecast unavailable, showing preset' : 'Live forecast unavailable · showing preset');
        syncAllConditionsToRender(sim.setLiveFeed(null));
        syncUrlToHistory();
      }
    } finally {
      if (pendingActiveLiveSeq === reqSeq) pendingActiveLiveSeq = null;
    }
  };

  const selectSkier = (agentId: number, openInspector = true): void => {
    sim.selectedSkierId = agentId;
    if (openInspector) {
      hud.setInspectorVisible(true);
      hud.updateInspector(sim.agents[agentId] ?? null);
    }
  };

  const selectTrail = (trailIdx: number, moveCamera = true): void => {
    const sector = sim.sectorTerrain;
    const valid = sector && trailIdx >= 0 && trailIdx < sector.compiledTrails.length ? trailIdx : -1;
    selectedTrailIdx = valid;
    mountainRenderer.setHighlightedTrail(sector, valid);
    mountainRenderer.setHoveredTrail(null, -1);
    hud.setHoveredSlope(-1, 0, 0);
    hud.setSelectedTrail(valid);
    if (moveCamera && sector) {
      hud.setActiveCamera('drone');
      if (valid >= 0) {
        cameraRig.focusOnTrail(sector, valid, !renderEnabled);
      } else if (renderEnabled) {
        cameraRig.smoothResetDroneView(sim);
      } else {
        cameraRig.resetDroneView(sim);
      }
    }
    refreshTrailMapHud();
  };

  const syncSkierCountsHud = (): void => {
    const active = sim.selectedSkierId >= 0 ? sim.agents[sim.selectedSkierId] ?? null : null;
    const cm = cameraRig.getMode();
    const activeCat = (cm === 'follow' || cm === 'ski_pov') && active ? getSkierCategory(active.archetype) : null;
    hud.setSkierTypeCounts(sim.getArchetypeCounts(), activeCat);
  };

  const applyGroomingMode = (mode: GroomingMode): void => {
    const snap = sim.setGroomingMode(mode);
    hud.setGroomingMode(mode);
    syncAllConditionsToRender(snap);
    hud.updateTelemetry(sim.getTelemetry(), fpsSmoothed, sim.lift.singlesLineOpen);
    refreshTrailMapHud();
  };

  const applyRegroomNow = (): void => {
    const snap = sim.groomAllNow();
    mountainRenderer.clearSnowTracks();
    syncAllConditionsToRender(snap);
    hud.updateTelemetry(sim.getTelemetry(), fpsSmoothed, sim.lift.singlesLineOpen);
    refreshTrailMapHud();
  };

  let resortSwitchSeq = 0;

  const labelElements: HTMLSpanElement[] = [];
  const labelPoint = new THREE.Vector3();
  const lastLabelView = new THREE.Matrix4();
  const labelView = new THREE.Matrix4();
  let labelMountain: MappedMountain | undefined;
  let labelWidth = 0, labelHeight = 0;
  function updateStationLabels() {
    if (!landscape || cameraRig.getMode() !== 'whole_resort') return;
    const height = viewportHeight, width = viewportWidth;
    labelView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (labelMountain === landscape && labelView.equals(lastLabelView) && labelWidth === width && labelHeight === height) return;
    lastLabelView.copy(labelView);
    labelMountain = landscape;
    labelWidth = width;
    labelHeight = height;
    const used: {x: number; y: number; halfW: number}[] = [];
    for (const [i, station] of landscape.labels.entries()) {
      let el = labelElements[i];
      if (!el) {
        el = document.createElement('span');
        hudRoot.querySelector('#resort-station-labels')!.append(el);
        labelElements.push(el);
      }
      if (el.textContent !== station.name) el.textContent = station.name;
      labelPoint.copy(station.point).project(camera);
      const x = (labelPoint.x + 1) * width / 2, y = (1 - labelPoint.y) * height / 2;
      const halfW = Math.min(82, Math.max(46, Math.round(station.name.length * 3.8 + 14)));
      const inBounds = labelPoint.z <= 1 && labelPoint.z >= -1 && x >= halfW + 8 && x <= width - halfW - 8 && y >= 75 && y <= height - 100;
      const collides = (cy: number) => used.some(p => Math.abs(p.x - x) < p.halfW + halfW + 10 && Math.abs(p.y - cy) < 30);
      let placedY = y;
      let fits = inBounds;
      if (fits && collides(placedY)) {
        if (y - 30 >= 75 && !collides(y - 30)) placedY = y - 30;
        else if (y + 30 <= height - 100 && !collides(y + 30)) placedY = y + 30;
        else fits = false;
      }
      el.hidden = !fits;
      if (fits) {
        el.style.left = x + 'px';
        el.style.top = placedY + 'px';
        used.push({ x, y: placedY, halfW });
      }
    }
    for (let i = landscape.labels.length; i < labelElements.length; i++) labelElements[i].hidden = true;
  }

  const describeLandscape = (message?: string) => {
    const returnRoute = pickedLine?.kind === 'lift' && landscape?.network.areas?.find(
      area => area.returnToLift && area.liftId === pickedLine?.id,
    )?.descent;
    const detail = hudRoot.querySelector<HTMLElement>('#resort-terrain-detail')!;
    const nm = cachedNetworkMods;
    detail.textContent = returnRoute && pickedLine && nm ? nm.resortNetwork.displayName(pickedLine) + ' · Ski back via ' + returnRoute.name :
      message ?? (landscape ? 'Select a run or lift to see its name.' : 'Loading mapped terrain…');
    const outline = hudRoot.querySelector<HTMLElement>('#resort-area-outline')!;
    outline.hidden = !landscape;
    outline.classList.toggle('is-outlined', Boolean(landscape?.context.visible));
    outline.textContent = landscape?.context.visible ? 'Outlined area is the current simulation' :
      'The original lift area could not be aligned. Select a mapped lift or run to ride its terrain.';
    const review = pickedLine && landscape && nm && nm.networkSector.courseSelection(landscape.network, landscape.terrain, pickedLine);
    landscape?.selectCourse(review?.playable ? pickedLine?.id : undefined);
    const ride = hudRoot.querySelector<HTMLButtonElement>('#resort-terrain-ride')!;
    ride.hidden = !pickedLine || !nm?.networkSector.canModel(pickedLine) || review?.playable === false;
    ride.textContent = review ? 'Ride mapped descent' : pickedLine?.kind === 'run' ? 'Ride mapped run' : 'Open lift area';
    if (review) detail.textContent =
      review.text + (review.playable ? ' The circle marks the finish.' : '');
  };

  const loadLandscape = (sector: ResortSectorTerrain) => {
    const id = sector.spec.resortId;
    if (landscape?.network.resortId === id) {
      landscape.align(sector);
      terrain.setMapReference(landscape.context);
      return;
    }
    if (landscapeRequest?.id === id) return;
    terrain.setMapReference();
    labelMountain = undefined;
    landscape?.dispose();
    landscape = undefined;
    describeLandscape();
    const request = { id };
    landscapeRequest = request;
    void (async () => {
      const [{ resortNetwork }, { MappedMountain }] = await Promise.all([
        loadNetworkMods(),
        import('./render/MappedMountain.ts'),
      ]);
      const network = await resortNetwork.loadNetwork(id);
      const dem = await resortNetwork.loadNetworkTerrain(network);
      if (landscapeRequest !== request || sim.sectorTerrain?.spec.resortId !== id) return;
      landscape = new MappedMountain(network, dem);
      landscape.align(sim.sectorTerrain);
      scene.add(landscape.context);
      terrain.setMapReference(landscape.context);
      describeLandscape();
      if (cameraRig.getMode() === 'whole_resort') cameraRig.frameResort(landscape.bounds, northUp ? undefined : landscape.baseDirection);
    })().catch(() => {
      if (landscapeRequest !== request) return;
      if (cameraRig.getMode() === 'whole_resort') {
        hud.setActiveCamera('drone');
        cameraRig.setMode('drone', sim);
        hud.showResortLoadError(
          'The whole-resort terrain could not load. The lift area is available.',
          undefined,
          () => {
            if (!sim.sectorTerrain) return;
            hud.setActiveCamera('whole_resort');
            cameraRig.setMode('whole_resort', sim);
            loadLandscape(sim.sectorTerrain);
            syncUrlToHistory();
          },
        );
        syncUrlToHistory();
      }
    }).finally(() => {
      if (landscapeRequest === request) landscapeRequest = undefined;
    });
  };

  let landscapeDeferredTimer = 0;
  const scheduleLandscape = (sector: ResortSectorTerrain): void => {
    if (landscapeDeferredTimer) {
      window.clearTimeout(landscapeDeferredTimer);
      landscapeDeferredTimer = 0;
    }
    const id = sector.spec.resortId;
    if (landscape?.network.resortId === id || openWholeOnArrival || cameraRig.getMode() === 'whole_resort') {
      loadLandscape(sector);
      return;
    }
    terrain.setMapReference();
    landscapeDeferredTimer = window.setTimeout(() => {
      landscapeDeferredTimer = 0;
      if (sim.sectorTerrain?.spec.resortId === id) loadLandscape(sim.sectorTerrain);
    }, 1200);
  };

  const showSector = (sector: ResortSectorTerrain, snap: MountainConditionsSnapshot, syncRender = true): void => {
    pickedLine = undefined;
    if (cameraRig.getMode() === 'whole_resort') {
      hud.setActiveCamera('drone');
      cameraRig.setMode('drone', sim);
    }
    scheduleLandscape(sector);
    atmosphere.rebuildFloodlights(sector);
    atmosphere.fitShadowBounds(
      sector.snowBounds,
      (sector.spec.minY + sector.spec.maxY) * 0.5,
      Math.max(80, sector.spec.maxY - sector.spec.minY),
    );
    hud.setTrailMapSector(sector);
    hud.setTrailCallouts(sector.trailCallouts);
    const camMode = cameraRig.getMode();
    if (camMode === 'drone' || camMode === 'crest_cctv') cameraRig.setMode(camMode, sim);
    if (syncRender) {
      syncAllConditionsToRender(snap);
      syncSkierCountsHud();
      if (renderEnabled && urlSyncReady) renderSceneFrame();
    }
  };

  const applyResortSector = async (resortId: string, spec?: BakedSectorSpec, preserveWeather = false, mappedLiftId?: string): Promise<MountainConditionsSnapshot | null> => {
    const seq = ++resortSwitchSeq;
    const profile = getResortProfile(resortId);
    let sector;
    try {
      if (mappedLiftId) {
        const { resortNetwork, networkSector } = await loadNetworkMods();
        const network = await resortNetwork.loadNetwork(resortId);
        const lift = network.features.find(f => f.kind === 'lift' && f.id === mappedLiftId);
        if (!lift) throw new Error('Mapped lift is unavailable');
        spec = networkSector.buildNetworkSector(network, await resortNetwork.loadNetworkTerrain(network), lift, profile);
      }
      sector = spec ? new ResortSectorTerrain(spec) : await loadResortSectorTerrain(resortId);
    } catch (error) {
      if (seq !== resortSwitchSeq) return null;
      throw error;
    }
    if (seq !== resortSwitchSeq) return null;
    if (sim.isPlayerRiding()) exitRideSelfMode(true);
    flushDayClock();
    hud.setInspectorVisible(false);
    selectedTrailIdx = -1;
    let snap = sim.setResortWithSector(profile, sector, preserveWeather);
    if (urlSyncReady && !sector.spec.mappedTransfer && !sector.spec.courseRide) snap = sim.seekTimeOfDay(snap.selectedHour, isNight, true);
    terrain.setTerrainProvider(sector);
    mountainRenderer.rebuildSectorProps(sector);
    mountainRenderer.clearSnowTracks();
    showSector(sector, snap);
    const starterIdx = sim.getStarterTrailIndex();
    if (starterIdx >= 0) selectTrail(starterIdx, false);
    return snap;
  };

  const heldPlayKeys = new Set<string>();
  const isPlayControlKey = (code: string): boolean =>
    code === 'KeyA' ||
    code === 'ArrowLeft' ||
    code === 'KeyD' ||
    code === 'ArrowRight' ||
    code === 'KeyW' ||
    code === 'ArrowUp' ||
    code === 'KeyS' ||
    code === 'ArrowDown' ||
    code === 'Space';

  let lastReportedPlayerLapSeq = 0;

  const syncPlayerControlInput = (): void => {
    const left = heldPlayKeys.has('KeyA') || heldPlayKeys.has('ArrowLeft') || heldPlayKeys.has('TouchLeft');
    const right = heldPlayKeys.has('KeyD') || heldPlayKeys.has('ArrowRight') || heldPlayKeys.has('TouchRight');
    const tuck = heldPlayKeys.has('KeyW') || heldPlayKeys.has('ArrowUp') || heldPlayKeys.has('TouchTuck');
    const brake = heldPlayKeys.has('KeyS') || heldPlayKeys.has('ArrowDown') || heldPlayKeys.has('TouchBrake');
    const jump = heldPlayKeys.has('Space') || heldPlayKeys.has('TouchJump');
    sim.setPlayerInput({
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      tuck,
      brake,
      jump,
    });
  };

  const exitRideSelfMode = (resetCam = true): void => {
    heldPlayKeys.clear();
    sim.stopPlayerRide();
    terrain.setOverlayMode(planningOverlayMode);
    if (playback === 'ride') setPlayback('paused');
    hud.setRideSelfActive(false);
    if (resetCam && (cameraRig.getMode() === 'follow' || cameraRig.getMode() === 'ski_pov')) {
      hud.setActiveCamera('drone');
      cameraRig.setMode('drone', sim);
      refreshTrailMapHud();
    }
  };

  const returnToOverview = (): void => {
    exitRideSelfMode(!renderEnabled);
    selectTrail(-1, true);
  };

  const enterRideSelfMode = (trailIdx = rideTrailIndex()): void => {
    if (!renderEnabled) setRenderActive(true);
    const pAgent = sim.startPlayerRide(sim.selectedSkierId, trailIdx);
    if (!pAgent) return;
    terrain.setOverlayMode('realism');
    setPlayback('ride');
    lastReportedPlayerLapSeq = sim.playerLapSeq;
    heldPlayKeys.clear();
    selectSkier(pAgent.id, false);
    if (cameraRig.getMode() !== 'follow' && cameraRig.getMode() !== 'ski_pov') {
      hud.setActiveCamera('follow');
      cameraRig.setMode('follow', sim);
    } else if (cameraRig.getMode() === 'ski_pov') {
      cameraRig.setMode('ski_pov', sim);
    }
    hud.setRideSelfActive(true, sim.getPlayerRunName());
    canvas.focus({ preventScroll: true });
    hud.updateRideSelfBanner(pAgent, cameraRig.getMode());
    refreshTrailMapHud();
  };

  hud = new AlpineHud(hudRoot, {
    onNetworkAreaChange: async (spec) => {
      const id = sim.conditions.resort.id;
      if (spec && spec.resortId !== id) return;
      const snap = await applyResortSector(id, spec, true);
      if (snap && spec && spec.podId === `network-${spec.trails[0].id}`) selectTrail(0, true);
      if (snap) syncUrlToHistory();
    },
    onPickerClosed: () => {
      if (directoryEntry) {
        directoryEntry = undefined;
        syncUrlToHistory();
      }
    },
    onResortChange: (resortId, mappedLiftId) => {
      const switchResort = (targetResortId: string, targetLiftId?: string): void => {
        directoryEntry = undefined;
        hud.cancelTimeScrub();
        hud.showResortLoadError(null);
        // Cancel any in-flight live sync for the previous resort so stale responses
        // cannot overwrite the new resort or leave the sync control stuck spinning.
        if (pendingActiveLiveSeq !== null) {
          liveRequestSeq++;
          pendingActiveLiveSeq = null;
          hud.setLiveStatusMessage(null, false);
        }
        if (targetResortId === sim.conditions.resort.id && !targetLiftId) {
          resortSwitchSeq++;
          hud.setResortLoading(null);
          hud.setDayPlanOpen(true);
          if (liveModeActive && liveWeatherAvailable(targetResortId) && !sim.conditions.liveFeed) {
            void applyLiveForActiveResort();
          }
          return;
        }
        const profile = getResortProfile(targetResortId);
        const switchRequest = applyResortSector(targetResortId, undefined, false, targetLiftId);
        const seq = resortSwitchSeq;
        const showOpening = window.setTimeout(() => {
          if (seq === resortSwitchSeq) hud.setResortLoading(profile.name);
        }, 180);
        void switchRequest.then((applied) => {
          if (!applied || seq !== resortSwitchSeq) return;
          recordRecentResort(targetResortId);
          liveRequestSeq++;
          pendingActiveLiveSeq = null;
          hud.setLiveStatusMessage(null, false);
          hud.setDayPlanOpen(true);
          syncTomorrowPreviewForActive();
          syncUrlToHistory();
          if (liveModeActive) void applyLiveForActiveResort();
        }).catch((error: unknown) => {
          console.error('Resort switch failed', error);
          const retryUrl = getShareUrl();
          retryUrl.searchParams.set('resort', targetResortId);
          if (targetLiftId) retryUrl.searchParams.set('area', targetLiftId);
          else retryUrl.searchParams.delete('area');
          retryUrl.searchParams.delete('weather');
          if (seq === resortSwitchSeq) {
            hud.showResortLoadError(
              `Could not load ${profile.name}.`,
              retryUrl.href,
              () => switchResort(targetResortId, targetLiftId),
            );
          }
        }).finally(() => {
          window.clearTimeout(showOpening);
          if (seq === resortSwitchSeq) hud.setResortLoading(null);
        });
      };
      switchResort(resortId, mappedLiftId);
    },
    onOpenResortAtHour: (resortId, hour) => {
      if (sim.isPlayerRiding()) exitRideSelfMode(false);
      setPlayback('paused');
      followLiveClock = false;
      if (resortId === sim.conditions.resort.id) {
        seekResortTime(hour, true);
        syncUrlToHistory();
        return;
      }
      const profile = getResortProfile(resortId);
      const req = applyResortSector(resortId, undefined, false);
      const seq = resortSwitchSeq;
      const showOpening = window.setTimeout(() => {
        if (seq === resortSwitchSeq) hud.setResortLoading(profile.name);
      }, 180);
      void req.then((applied) => {
        if (!applied || seq !== resortSwitchSeq) return;
        recordRecentResort(resortId);
        liveRequestSeq++;
        pendingActiveLiveSeq = null;
        hud.setLiveStatusMessage(null, false);
        seekResortTime(hour, true);
        syncTomorrowPreviewForActive();
        syncUrlToHistory();
        if (liveModeActive) void applyLiveForActiveResort();
      }).catch((error: unknown) => {
        console.error('Resort hour jump failed', error);
        if (seq === resortSwitchSeq) hud.showResortLoadError(`Could not load ${profile.name}.`);
      }).finally(() => {
        window.clearTimeout(showOpening);
        if (seq === resortSwitchSeq) hud.setResortLoading(null);
      });
    },
    onOpenResortOnDay: (resortId, day) => {
      userChoseForecastDay = true;
      selectedForecastDay = day;
      liveModeActive = true;
      activeWeatherDeltas = null;
      syncHudLiveFeeds();
      if (resortId === sim.conditions.resort.id) {
        const raw = baseLiveFeeds[resortId] ?? sim.conditions.liveFeed;
        if (raw) {
          if (day === 'tomorrow' && !raw.tomorrow?.hourlySlots?.length) {
            const reqSeq = ++liveRequestSeq;
            void ensureTomorrowForecast(sim.conditions.resort, raw).then((enriched) => {
              updateLiveFeeds({ [resortId]: enriched });
              if (reqSeq !== liveRequestSeq || sim.conditions.resort.id !== resortId || selectedForecastDay !== day) return;
              applyCurrentLiveFeed(enriched, 9.0);
            });
          } else {
            applyCurrentLiveFeed(raw, day === 'tomorrow' ? 9.0 : undefined);
          }
        } else {
          void applyLiveForActiveResort(false);
        }
        return;
      }
      if (sim.isPlayerRiding()) exitRideSelfMode(false);
      setPlayback('paused');
      followLiveClock = day === 'today';
      const profile = getResortProfile(resortId);
      const req = applyResortSector(resortId, undefined, false);
      const seq = resortSwitchSeq;
      const showOpening = window.setTimeout(() => {
        if (seq === resortSwitchSeq) hud.setResortLoading(profile.name);
      }, 180);
      void req.then((applied) => {
        if (!applied || seq !== resortSwitchSeq) return;
        recordRecentResort(resortId);
        liveRequestSeq++;
        pendingActiveLiveSeq = null;
        hud.setLiveStatusMessage(null, false);
        syncTomorrowPreviewForActive();
        syncUrlToHistory();
        void applyLiveForActiveResort(false);
      }).catch((error: unknown) => {
        console.error('Resort day jump failed', error);
        if (seq === resortSwitchSeq) hud.showResortLoadError(`Could not load ${profile.name}.`);
      }).finally(() => {
        window.clearTimeout(showOpening);
        if (seq === resortSwitchSeq) hud.setResortLoading(null);
      });
    },
    onOpenFiveDayCompare: (regionId) => {
      const seq = ++fiveDayReqSeq;
      const resorts = getComparisonResorts(regionId).filter((r) => liveWeatherAvailable(r.id));
      if (!resorts.length) {
        hud.setCompareFiveDayLoading(false);
        return;
      }
      void (async () => {
        try {
          const feeds = await loadRegionLiveFeeds(regionId, false);
          if (Object.keys(feeds).length > 0) updateLiveFeeds(feeds);
          if (seq !== fiveDayReqSeq) return;
          const enriched = await ensureDailyOutlookForRegion(resorts, baseLiveFeeds);
          if (Object.keys(enriched).length > 0) updateLiveFeeds(enriched);
        } catch {
          // Keep any partial cached outlook rendered cleanly.
        } finally {
          if (seq === fiveDayReqSeq) hud.setCompareFiveDayLoading(false);
        }
      })();
    },
    onToggleSavedResort: (resortId) => {
      const prevIds = loadUserPreferences().savedResortIds ?? [];
      const { saved, savedResortIds } = toggleSavedResort(resortId);
      hud.setSavedResortIds(savedResortIds);
      if (!saved && prevIds.includes(resortId)) {
        const name = getResortProfile(resortId).name.replace(/ Mountain Resort| Resort/i, '');
        showUndoToast({
          message: `Removed ${name} from My Mountains`,
          onUndo: () => {
            saveUserPreferencesPatch({ savedResortIds: prevIds });
            hud.setSavedResortIds(prevIds);
          },
        });
      }
    },
    onOpenSavedCompare: (resortIds) => {
      const seq = ++savedCompareReqSeq;
      const resorts = resortIds
        .map((id) => getResortProfile(id))
        .filter((r, i, arr) => liveWeatherAvailable(r.id) && arr.findIndex((x) => x.id === r.id) === i);
      if (!resorts.length) return;
      void (async () => {
        try {
          const feeds = await fetchPublishedRegion(resorts, false);
          if (Object.keys(feeds).length > 0) updateLiveFeeds(feeds);
          if (seq !== savedCompareReqSeq) return;
          if (selectedForecastDay === 'tomorrow') {
            const enrichedTmrw = await ensureTomorrowForRegion(resorts, baseLiveFeeds);
            if (Object.keys(enrichedTmrw).length > 0) updateLiveFeeds(enrichedTmrw);
            if (seq !== savedCompareReqSeq) return;
          }
          const enriched5 = await ensureDailyOutlookForRegion(resorts, baseLiveFeeds);
          if (Object.keys(enriched5).length > 0) updateLiveFeeds(enriched5);
        } catch {
          // Keep cached / preset feeds visible if offline.
        }
      })();
    },
    onOpenFiveDaySavedCompare: (resortIds) => {
      const seq = ++fiveDayReqSeq;
      const resorts = resortIds
        .map((id) => getResortProfile(id))
        .filter((r, i, arr) => liveWeatherAvailable(r.id) && arr.findIndex((x) => x.id === r.id) === i);
      if (!resorts.length) {
        hud.setCompareFiveDayLoading(false);
        return;
      }
      void (async () => {
        try {
          const feeds = await fetchPublishedRegion(resorts, false);
          if (Object.keys(feeds).length > 0) updateLiveFeeds(feeds);
          if (seq !== fiveDayReqSeq) return;
          const enriched = await ensureDailyOutlookForRegion(resorts, baseLiveFeeds);
          if (Object.keys(enriched).length > 0) updateLiveFeeds(enriched);
        } catch {
          // Keep partial cached outlook rendered.
        } finally {
          if (seq === fiveDayReqSeq) hud.setCompareFiveDayLoading(false);
        }
      })();
    },
    onPlanPreview: (trailIdx, hour) => {
      if (sim.isPlayerRiding()) exitRideSelfMode(false);
      setPlayback('paused');
      followLiveClock = false;
      seekResortTime(hour);
      selectTrail(trailIdx, true);
      syncUrlToHistory();
    },
    onUnitChange: (units) => {
      activeUnits = units;
      saveUserPreferencesPatch({ units });
      const r = sim.conditions.resort;
      terrain.setElevationUniforms(r.baseElevationM, r.summitElevationM, units === 'imperial');
      refreshTrailMapHud();
    },
    onTimeChange: (hour, settled = true) => {
      followLiveClock = false;
      seekResortTime(hour);
      if (settled) syncUrlToHistory();
    },
    onForecastDayChange: (day) => {
      userChoseForecastDay = true;
      const resort = sim.conditions.resort;
      if (!liveWeatherAvailable(resort.id)) return;
      liveModeActive = true;
      activeWeatherDeltas = null;
      const raw = baseLiveFeeds[resort.id] ?? sim.conditions.liveFeed;
      if (!raw) {
        selectedForecastDay = day;
        void applyLiveForActiveResort(false);
        return;
      }
      if (day === 'tomorrow') {
        if (raw.tomorrow?.hourlySlots?.length) {
          selectedForecastDay = 'tomorrow';
          syncHudLiveFeeds();
          hud.setLiveStatusMessage(null, false);
          applyCurrentLiveFeed(raw, 9.0);
          void ensureRegionLiveFeed(getComparisonRegionForResort(resort));
          return;
        }
        hud.setForecastDayUi(selectedForecastDay, true);
        const switchSeq = ++liveRequestSeq;
        void ensureTomorrowForecast(resort, raw).then((enriched) => {
          if (switchSeq !== liveRequestSeq || sim.conditions.resort.id !== resort.id) return;
          if (enriched.tomorrow?.hourlySlots?.length) {
            selectedForecastDay = 'tomorrow';
            updateLiveFeeds({ [resort.id]: enriched });
            syncHudLiveFeeds();
            hud.setLiveStatusMessage(null, false);
            applyCurrentLiveFeed(enriched, 9.0);
            void ensureRegionLiveFeed(getComparisonRegionForResort(resort));
          } else {
            hud.setForecastDayUi('today', false);
            hud.setLiveStatusMessage(
              typeof navigator !== 'undefined' && navigator.onLine === false
                ? 'Tomorrow forecast unavailable offline'
                : 'Tomorrow forecast unavailable right now',
              false,
            );
          }
        }).catch(() => {
          if (switchSeq === liveRequestSeq) hud.setForecastDayUi('today', false);
        });
        return;
      }
      selectedForecastDay = 'today';
      syncHudLiveFeeds();
      hud.setLiveStatusMessage(null, false);
      const todayHour =
        raw.localHour < 8.0
          ? 8.5
          : raw.localHour > 16.0
            ? 15.5
            : Math.max(8, Math.min(16, Math.round(raw.localHour * 4) / 4));
      applyCurrentLiveFeed(raw, todayHour);
    },
    onNightToggle: (night) => {
      isNight = night;
      syncAllConditionsToRender(sim.setTimeOfDay(sim.conditions.selectedHour, isNight));
    },
    onPlayDayToggle: (playing) => {
      followLiveClock = false;
      if (playing && !sim.isPlayerRiding()) {
        if (sim.conditions.selectedHour >= 16) seekResortTime(8, true);
        sim.rememberTimelinePosition();
        setPlayback('day');
      } else if (playing) {
        setPlayback('ride');
      } else {
        setPlayback('paused');
        syncUrlToHistory();
      }
    },
    onMogulsToggle: (visible) => { terrain.setMogulsVisible(visible); markSceneDirty(); },
    onScenarioChange: (scenario, resetBase) => {
      liveModeActive = false;
      activeWeatherDeltas = null;
      liveRequestSeq++;
      hud.setLiveStatusMessage(null, false);
      syncAllConditionsToRender(sim.setScenario(scenario, resetBase));
      syncUrlToHistory();
    },
    onRefreshLive: () => {
      if (!liveWeatherAvailable(sim.conditions.resort.id)) return;
      liveModeActive = true;
      activeWeatherDeltas = null;
      void applyLiveForActiveResort(true);
    },
    onResetToLive: () => {
      const resortId = sim.conditions.resort.id;
      if (!liveWeatherAvailable(resortId)) return;
      const prevEdited = sim.conditions.snapshot.weatherEdited;
      const prevOverrides = { ...sim.conditions.snapshot.overrides };
      const prevDeltas = activeWeatherDeltas ? { ...activeWeatherDeltas } : null;
      const restoreCustom = (): void => {
        activeWeatherDeltas = prevDeltas;
        const snap = sim.setWeatherOverrides(prevOverrides);
        syncAllConditionsToRender(snap);
        syncUrlToHistory();
      };
      liveModeActive = true;
      activeWeatherDeltas = null;
      const cached = baseLiveFeeds[resortId];
      if (cached && !cached.isStaleFallback && Date.now() - cached.fetchedAtMs < LIVE_CACHE_TTL_MS) {
        hud.setLiveStatusMessage(null, false);
        applyCurrentLiveFeed(cached, sim.conditions.selectedHour);
      } else {
        void applyLiveForActiveResort(false);
      }
      if (prevEdited) {
        showUndoToast({
          message: 'Returned to live weather forecast',
          onUndo: restoreCustom,
        });
      }
    },
    onWeatherChange: (patch) => {
      liveRequestSeq++;
      hud.setLiveStatusMessage(null);
      const snap = sim.setWeatherOverrides(patch);
      const deltas = computeActiveWeatherDeltas(snap, liveFeedsMap);
      activeWeatherDeltas = Object.keys(deltas).length > 0 ? deltas : null;
      syncAllConditionsToRender(snap);
      syncUrlToHistory();
    },
    onOverlayChange: (mode) => {
      planningOverlayMode = mode;
      terrain.setOverlayMode(sim.isPlayerRiding() ? 'realism' : mode);
      markSceneDirty();
    },
    onPinsToggle: () => {
      // Handled via AlpineHud internal visibility flag + per-frame projection loop
    },
    onGazeConesToggle: (enabled) => {
      mountainRenderer.setGazeConesVisible(enabled);
    },
    onCameraChange: (mode) => {
      if (sim.isPlayerRiding() && mode !== 'follow' && mode !== 'ski_pov') {
        exitRideSelfMode(false);
      }
      if (mode === 'drone' && selectedTrailIdx >= 0) {
        selectedTrailIdx = -1;
        mountainRenderer.setHighlightedTrail(null, -1);
        hud.setSelectedTrail(-1);
      }
      cameraRig.setMode(mode, sim);
      if (mode === 'whole_resort' && sim.sectorTerrain) {
        pickedLine = undefined;
        describeLandscape();
        if (landscape) cameraRig.frameResort(landscape.bounds, northUp ? undefined : landscape.baseDirection);
        else loadLandscape(sim.sectorTerrain);
      }
      syncUrlToHistory();
      if ((mode === 'follow' || mode === 'ski_pov') && sim.selectedSkierId >= 0 && !sim.isPlayerRiding()) {
        hud.setInspectorVisible(true);
        hud.updateInspector(sim.agents[sim.selectedSkierId] ?? null);
      } else if (sim.isPlayerRiding()) {
        hud.setInspectorVisible(false);
      }
      if (sim.isPlayerRiding()) {
        hud.updateRideSelfBanner(sim.agents[sim.playerAgentId] ?? null, mode);
      }
      refreshTrailMapHud();
    },
    onEquipmentModeChange: (mode) => {
      syncAllConditionsToRender(sim.setEquipmentMode(mode, true));
      mountainRenderer.clearSnowTracks();
    },
    onSkierCountChange: (count) => {
      if (sim.isPlayerRiding()) exitRideSelfMode(true);
      sim.setSkierCount(count);
      mountainRenderer.clearSnowTracks();
      syncSkierCountsHud();
      syncUrlToHistory();
    },
    onSkillMixChange: (mix) => {
      if (sim.isPlayerRiding()) exitRideSelfMode(true);
      sim.setSkillMix(mix);
      mountainRenderer.clearSnowTracks();
      syncSkierCountsHud();
      syncUrlToHistory();
    },
    onSinglesLineToggle: (enabled) => {
      sim.setSinglesLineOpen(enabled);
    },
    onGroomingModeChange: (mode) => {
      applyGroomingMode(mode);
    },
    onRegroomNow: () => {
      applyRegroomNow();
    },
    onSelectSkierCategory: (category) => {
      const agent = sim.findNextSkierByCategory(category, sim.selectedSkierId);
      if (agent) {
        hud.setDrawerOpen(false);
        selectSkier(agent.id, true);
        hud.setActiveCamera('follow');
        cameraRig.setMode('follow', sim);
        syncSkierCountsHud();
        refreshTrailMapHud();
      }
    },
    onTrailGroomToggle: (trailIdx) => {
      const snap = sim.toggleTrailGroomed(trailIdx);
      syncAllConditionsToRender(snap);
      hud.updateTelemetry(sim.getTelemetry(), fpsSmoothed, sim.lift.singlesLineOpen);
      refreshTrailMapHud();
    },
    onTrailSelect: (trailIdx) => {
      selectTrail(trailIdx, true);
    },
    onDropInTrail: (trailIdx) => {
      selectTrail(trailIdx, false);
      enterRideSelfMode(trailIdx);
    },
    onDispatchWatchableSnowcat: () => {
      const targetTrail =
        selectedTrailIdx >= 0
          ? selectedTrailIdx
          : (sim.sectorTerrain?.primaryGroomTrailIdx ?? -1);
      sim.dispatchWatchableSnowcat(targetTrail >= 0 ? targetTrail : undefined);
      if (playback === 'paused') setPlayback('ride');
      hud.setDrawerOpen(false);
      if (!sim.isPlayerRiding()) {
        hud.setActiveCamera('drone');
        cameraRig.trackSnowcat(sim, false);
      }
      hud.updateTelemetry(sim.getTelemetry(), fpsSmoothed, sim.lift.singlesLineOpen);
    },
    onMapNavigate: (worldX, worldZ, immediate) => {
      if (sim.isPlayerRiding()) exitRideSelfMode(false);
      if (selectedTrailIdx >= 0) {
        selectedTrailIdx = -1;
        mountainRenderer.setHighlightedTrail(null, -1);
        hud.setSelectedTrail(-1);
      }
      hud.setActiveCamera('drone');
      cameraRig.flyToWorldPoint(sim, worldX, worldZ, undefined, immediate);
      refreshTrailMapHud();
    },
    onZoneJump: (zone) => {
      if (sim.isPlayerRiding()) exitRideSelfMode(false);
      if (selectedTrailIdx >= 0) {
        selectedTrailIdx = -1;
        mountainRenderer.setHighlightedTrail(null, -1);
        hud.setSelectedTrail(-1);
      }
      hud.setActiveCamera('drone');
      cameraRig.flyToZone(sim, zone);
      refreshTrailMapHud();
    },
    onClickToolChange: (tool) => {
      clickTool = tool;
    },
    onClearObstacles: () => {
      const removed = sim.obstacles.map((o) => ({ type: o.type, x: o.x, z: o.z, yaw: o.yaw }));
      sim.clearObstacles();
      if (removed.length > 0) {
        showUndoToast({
          message: `Cleared ${removed.length} slope ${removed.length === 1 ? 'obstacle' : 'obstacles'}`,
          onUndo: () => {
            for (const o of removed) sim.addObstacle(o.type, o.x, o.z, o.yaw);
          },
        });
      }
    },
    onMuteToggle: () => {
      toggleAudioMute();
    },
    onRenderToggle: (enabled) => {
      setRenderActive(enabled);
    },
    onFollowSelected: () => {
      hud.setActiveCamera('follow');
      cameraRig.setMode('follow', sim);
    },
    onNextSkier: () => {
      if (sim.isPlayerRiding()) return;
      const next = cameraRig.cycleFollowSkier(sim);
      if (next) selectSkier(next.id, true);
    },
    onCloseInspector: () => {
      if (sim.isPlayerRiding()) {
        exitRideSelfMode(true);
        return;
      }
      const m = cameraRig.getMode();
      if (m === 'follow' || m === 'ski_pov') {
        hud.setActiveCamera('drone');
        cameraRig.setMode('drone', sim);
      }
    },
    onSimFactorsChange: (patch) => {
      hud.setSimulationFactorsUi(sim.setSimulationFactors(patch));
    },
    onResetSimFactors: () => {
      hud.setSimulationFactorsUi(sim.resetSimulationFactors());
    },
    onPerformanceModeChange: (mode) => {
      saveUserPreferencesPatch({ performanceMode: mode });
      applyPerformanceMode(mode);
    },
    onRegionSelect: (regionId) => {
      void ensureRegionLiveFeed(regionId);
    },
    onRiderProfileChange: (profile: RiderProfile) => {
      saveUserPreferencesPatch({ riderProfile: profile });
      hud.setBestTrailHighlight(sim.getBestTrailForProfile(profile));
      syncUrlToHistory();
    },
    onToggleRideSelf: () => {
      if (sim.isPlayerRiding()) {
        exitRideSelfMode(true);
      } else {
        enterRideSelfMode();
      }
    },
    onTogglePlayerEquip: () => {
      if (!sim.isPlayerRiding()) return;
      sim.togglePlayerEquipment();
      hud.updateRideSelfBanner(sim.agents[sim.playerAgentId] ?? null, cameraRig.getMode());
      canvas.focus({ preventScroll: true });
    },
    onRestartPlayerRun: () => {
      const pAgent = sim.retryPlayerRun();
      if (!pAgent) return;
      setPlayback('ride');
      heldPlayKeys.clear();
      if (cameraRig.getMode() === 'ski_pov') {
        cameraRig.setMode('ski_pov', sim);
      }
      hud.setRideSelfActive(true, sim.getPlayerRunName());
      hud.updateRideSelfBanner(pAgent, cameraRig.getMode(), sim.getCurrentPlayerLapVertM());
      canvas.focus({ preventScroll: true });
    },
    onPickAnotherRun: () => {
      returnToOverview();
      hud.openTrailPicker();
    },
    onReturnToOverview: returnToOverview,
    onTakeOverSelectedSkier: () => {
      if (sim.selectedSkierId < 0) return;
      const pAgent = sim.takeOverSkierInPlace(sim.selectedSkierId);
      if (!pAgent) return;
      terrain.setOverlayMode('realism');
      setPlayback('ride');
      lastReportedPlayerLapSeq = sim.playerLapSeq;
      heldPlayKeys.clear();
      selectSkier(pAgent.id, false);
      if (cameraRig.getMode() !== 'follow' && cameraRig.getMode() !== 'ski_pov') {
        hud.setActiveCamera('follow');
        cameraRig.setMode('follow', sim);
      }
      hud.setRideSelfActive(true, sim.getPlayerRunName());
      canvas.focus({ preventScroll: true });
      hud.updateRideSelfBanner(pAgent, cameraRig.getMode(), sim.getCurrentPlayerLapVertM());
      refreshTrailMapHud();
    },
    onTriggerPlayerOllie: () => {
      if (!sim.isPlayerRiding()) return;
      sim.setPlayerInput({ jump: true });
      canvas.focus({ preventScroll: true });
      setTimeout(() => {
        if (!heldPlayKeys.has('Space')) {
          sim.setPlayerInput({ jump: false });
        }
      }, 120);
    },
    onSelectBestRun: () => {
      const best = sim.getBestTrailForProfile(hud.getRiderProfile());
      if (best) {
        selectTrail(best.trailIdx, true);
      }
    },
    onTouchRideControl: (ctrl, pressed) => {
      const map: Record<typeof ctrl, string> = {
        left: 'TouchLeft',
        right: 'TouchRight',
        tuck: 'TouchTuck',
        brake: 'TouchBrake',
        jump: 'TouchJump',
      };
      if (pressed) {
        heldPlayKeys.add(map[ctrl]);
      } else {
        heldPlayKeys.delete(map[ctrl]);
      }
      if (sim.isPlayerRiding()) {
        syncPlayerControlInput();
      }
    },
    onHomeResortChange: (resortId) => {
      saveUserPreferencesPatch({ homeResortId: resortId });
    },
    onPrefetchResort: (resortId) => {
      void loadBakedSectorSpec(resortId).catch(() => undefined);
    },
    onShareScenario: () => getShareUrl().href,
    onShareCompare: (opts) => applyCompareShareParams(getShareUrl(!followLiveClock), opts).href,
    onExportSnapshot: async () => {
      const { exportSnapshotCard } = await import('./render/SnapshotCardExporter.ts');
      const focus = cameraRig.getLookFocusXZ(sim);
      const activeIdx = selectedTrailIdx >= 0 ? selectedTrailIdx : focus.trailIdx;
      const activeTrailName =
        activeIdx >= 0 ? sim.sectorTerrain?.trailSummaries[activeIdx]?.name ?? null : null;
      // Render synchronously after dynamic import so the non-preserved WebGL drawing buffer
      // is populated on the exact same turn that exportSnapshotCard calls ctx.drawImage(canvas).
      if (renderEnabled) {
        renderSceneFrame();
      }
      const res = await exportSnapshotCard(canvas, {
        snap: sim.conditions.snapshot,
        units: activeUnits,
        riderProfile: hud.getRiderProfile(),
        activeTrailName,
        experience: hud.getDisplayedExperience() ?? undefined,
      });
      return res.ok;
    },
  });

  // WebGL context-loss recovery overlay (mobile / low-VRAM resilience)
  let webglLostOverlay: HTMLDivElement | null = null;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (!webglLostOverlay) {
      webglLostOverlay = document.createElement('div');
      webglLostOverlay.className = 'webgl-recovery-overlay';
      webglLostOverlay.setAttribute('role', 'alert');
      webglLostOverlay.innerHTML = `
        <div class="webgl-recovery-card glass-panel">
          <div class="webgl-recovery-title">3D Graphics Context Paused</div>
          <p class="webgl-recovery-copy">Your GPU temporarily released the WebGL context. You can reload the 3D mountain or switch to lightweight 2D Report Mode.</p>
          <div class="webgl-recovery-actions">
            <button type="button" class="hud-btn active" id="btn-ctx-reload">Reload 3D View</button>
            <button type="button" class="hud-btn" id="btn-ctx-2d">Use 2D Report Mode</button>
          </div>
        </div>
      `;
      document.body.appendChild(webglLostOverlay);
      webglLostOverlay.querySelector('#btn-ctx-reload')?.addEventListener('click', () => window.location.reload());
      webglLostOverlay.querySelector('#btn-ctx-2d')?.addEventListener('click', () => {
        webglLostOverlay?.classList.add('hidden');
        setRenderActive(false);
      });
    } else {
      webglLostOverlay.classList.remove('hidden');
    }
  });

  canvas.addEventListener('webglcontextrestored', () => {
    webglLostOverlay?.classList.add('hidden');
    if (renderEnabled && rafId === 0 && animateFrame) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(animateFrame);
    }
  });

  // Sync initial default-muted audio button, persisted user prefs & shareable URL state (URL overrides prefs)
  setPlayback('paused');
  hud.setMuted(audio ? audio.isMuted() : true);
  hud.setGroomingMode(sim.groomingMode);
  hud.setSimulationFactorsUi(sim.factors);
  if (savedPrefs.units) {
    activeUnits = savedPrefs.units;
    hud.setUnits(savedPrefs.units, true);
  }
  if (savedPrefs.homeResortId) {
    hud.setHomeResortId(savedPrefs.homeResortId);
  }
  hud.setSavedResortIds(savedPrefs.savedResortIds ?? []);
  const initialProfile = urlInit.profile ?? savedPrefs.riderProfile;
  if (initialProfile) {
    hud.setRiderProfile(initialProfile, true);
  }
  applyPerformanceMode(savedPrefs.performanceMode ?? activePerformanceMode);
  showSector(opening.sector, sim.conditions.snapshot, false);
  hud.setCrowdCountUi(sim.targetSkierCount);
  if (opening.notice) hud.showResortLoadError(opening.notice.text, opening.notice.retryUrl);
  if (opening.selectedTrail) {
    selectTrail(0, true);
  } else if (!openWholeOnArrival) {
    const starterIdx = sim.getStarterTrailIndex();
    if (starterIdx >= 0) selectTrail(starterIdx, false);
  }
  if (urlInit.crowd !== undefined && urlInit.crowd !== Math.round(sim.conditions.crowdFactor * 280)) {
    sim.setSkierCount(urlInit.crowd);
    hud.setCrowdCountUi(sim.targetSkierCount);
  }
  if (urlInit.mix && urlInit.mix !== sim.skillMix) {
    sim.setSkillMix(urlInit.mix);
    hud.setSkillMixUi(sim.skillMix);
  }
  if (urlInit.wx && urlInit.wx !== 'live') {
    liveModeActive = false;
    syncAllConditionsToRender(sim.setScenario(urlInit.wx));
  }
  if (urlInit.weather && sim.conditions.resort.id === initialResortId) {
    liveModeActive = false;
    syncAllConditionsToRender(sim.setWeatherOverrides(urlInit.weather.inputs, urlInit.weather));
  }
  const initialHour = urlInit.hour ?? sim.conditions.selectedHour;
  if (sim.sectorTerrain?.spec.mappedTransfer || sim.sectorTerrain?.spec.courseRide) {
    syncAllConditionsToRender(sim.setTimeOfDay(initialHour, isNight));
    sim.restartTransfer();
  } else seekResortTime(initialHour, true);
  syncSkierCountsHud();
  if (openWholeOnArrival) {
    hud.setActiveCamera('whole_resort');
    cameraRig.setMode('whole_resort', sim);
    if (landscape) cameraRig.frameResort(landscape.bounds, northUp ? undefined : landscape.baseDirection);
    else if (sim.sectorTerrain) loadLandscape(sim.sectorTerrain);
  }
  urlSyncReady = true;
  if (liveModeActive && prefetchedInitialFeed) {
    // If the active resort's parallel forecast fetch already arrived (or completes within 180 ms),
    // apply it before lifting the boot splash so visitors see live (or cached offline) conditions immediately.
    const fastFeed = await Promise.race([
      prefetchedInitialFeed.catch(() => null),
      new Promise<null>(resolve => window.setTimeout(() => resolve(null), 180)),
    ]);
    if (fastFeed && fastFeed.resortId === sim.conditions.resort.id) {
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      hud.setOfflineState(isOffline);
      if (isOffline) hud.setLiveStatusMessage('Offline · using cached forecast');
      updateLiveFeeds({ [fastFeed.resortId]: fastFeed });
      applyCurrentLiveFeed(fastFeed);
      if (!isOffline) {
        window.setTimeout(() => { void ensureRegionLiveFeed(initialRegionId); }, 1200);
      }
    } else {
      syncUrlToHistory();
      void applyLiveForActiveResort();
    }
  } else {
    syncUrlToHistory();
    if (liveModeActive) void applyLiveForActiveResort();
  }
  dismissBootSplash();
  // Sync cloud-promoted calibration & fleet status non-blockingly after first paint.
  subscribeModelStatus((_status, calibrationUpgraded) => {
    if (!calibrationUpgraded) return;
    const raw = sim.conditions.liveFeed ? (baseLiveFeeds[sim.conditions.resort.id] ?? sim.conditions.liveFeed) : null;
    if (raw) {
      applyCurrentLiveFeed(raw, sim.conditions.selectedHour);
    } else {
      const snap = sim.conditions.solveAtHour(sim.conditions.selectedHour);
      syncAllConditionsToRender(snap);
    }
  });
  void fetchLiveModelStatus();
  if (directoryEntry) hud.openDirectoryDetail(directoryEntry);
  else if (initialCompareRegion) {
    if (urlInit.pass) hud.setComparePassFilter(urlInit.pass);
    if (initialCompareRegion === 'saved') {
      hud.setPickerOpen(true, 'compare');
      hud.setCompareSavedActive(true);
    } else {
      const validRegion = getComparisonResorts(initialCompareRegion as RegionId).length > 0
        ? (initialCompareRegion as RegionId)
        : getComparisonRegionForResort(sim.conditions.resort);
      hud.setSelectedRegion(validRegion);
      hud.setPickerOpen(true, 'compare');
    }
    if (urlInit.horizon === '5day') {
      hud.setCompareFiveDayActive(true);
    }
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('compare');
    cleanUrl.searchParams.delete('horizon');
    cleanUrl.searchParams.delete('pass');
    window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
  }
  const checkLiveWeatherAge = (forceOnReconnect = false): void => {
    if (!document.hidden) hud.refreshForecastTrust();
    const feed = sim.conditions.liveFeed;
    if (!document.hidden && liveModeActive && liveWeatherAvailable(sim.conditions.resort.id) &&
      (forceOnReconnect || pendingActiveLiveSeq === null) &&
      (!feed || feed.isStaleFallback || Date.now() - feed.fetchedAtMs >= LIVE_CACHE_TTL_MS)) {
      void applyLiveForActiveResort(forceOnReconnect);
    }
  };
  window.setInterval(() => checkLiveWeatherAge(false), 60_000);
  document.addEventListener('visibilitychange', () => {
    lastTime = performance.now();
    checkLiveWeatherAge(false);
  });
  window.addEventListener('offline', () => {
    hud.setOfflineState(true);
    const activeFeed = sim.conditions.liveFeed;
    const rawFeed = activeFeed ? (baseLiveFeeds[activeFeed.resortId] ?? activeFeed) : null;
    if (rawFeed && !rawFeed.isStaleFallback) {
      const stale = { ...rawFeed, isStaleFallback: true };
      updateLiveFeeds({ [rawFeed.resortId]: stale });
      applyCurrentLiveFeed(stale);
    } else {
      hud.refreshForecastTrust();
    }
  });
  window.addEventListener('online', () => {
    hud.setOfflineState(false);
    checkLiveWeatherAge(true);
  });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    hud.setOfflineState(true);
  }

  // Keyboard shortcuts: 1-5 Camera views, P Ride Yourself, A/D/W/S/Space Playable carve/tuck/brake, E Swap ski/board, [/] Speed, G Groom, M Mute, R Render, Esc Exit/Clear
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    const inTextOrDialog =
      e.target instanceof Element &&
      Boolean(e.target.closest('input, textarea, select, [contenteditable], [role=dialog]'));
    const onInteractiveButton =
      e.target instanceof Element &&
      Boolean(e.target.closest('button, a, [role=button]'));
    if (sim.isPlayerRiding() && isPlayControlKey(e.code) && !inTextOrDialog && !(e.code === 'Space' && onInteractiveButton)) {
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      heldPlayKeys.add(e.code);
      syncPlayerControlInput();
      return;
    }
    if (
      e.key !== 'Escape' &&
      e.target instanceof Element &&
      e.target.closest('input, textarea, select, button, a, [contenteditable], [role=button], [role=dialog]')
    ) {
      return;
    }
    if (e.key === 'p' || e.key === 'P') {
      if (sim.isPlayerRiding()) {
        exitRideSelfMode(true);
      } else {
        enterRideSelfMode();
      }
    } else if ((e.key === 'e' || e.key === 'E') && sim.isPlayerRiding()) {
      sim.togglePlayerEquipment();
      hud.updateRideSelfBanner(sim.agents[sim.playerAgentId] ?? null, cameraRig.getMode());
    } else if (e.key === '1') {
      if (sim.isPlayerRiding()) exitRideSelfMode(false);
      selectedTrailIdx = -1;
      mountainRenderer.setHighlightedTrail(null, -1);
      hud.setSelectedTrail(-1);
      hud.setActiveCamera('drone');
      cameraRig.setMode('drone', sim);
      refreshTrailMapHud();
    } else if (e.key === '2') {
      if (sim.isPlayerRiding()) exitRideSelfMode(false);
      hud.setActiveCamera('lift_pov');
      cameraRig.setMode('lift_pov', sim);
      refreshTrailMapHud();
    } else if (e.key === '3') {
      if (sim.isPlayerRiding()) exitRideSelfMode(false);
      hud.setActiveCamera('crest_cctv');
      cameraRig.setMode('crest_cctv', sim);
      refreshTrailMapHud();
    } else if (e.key === '4') {
      hud.setActiveCamera('follow');
      cameraRig.setMode('follow', sim);
      if (sim.isPlayerRiding()) {
        hud.setInspectorVisible(false);
        hud.updateRideSelfBanner(sim.agents[sim.playerAgentId] ?? null, 'follow');
      } else {
        hud.setInspectorVisible(true);
      }
      refreshTrailMapHud();
    } else if (e.key === '5') {
      hud.setActiveCamera('ski_pov');
      cameraRig.setMode('ski_pov', sim);
      if (sim.isPlayerRiding()) {
        hud.setInspectorVisible(false);
        hud.updateRideSelfBanner(sim.agents[sim.playerAgentId] ?? null, 'ski_pov');
      } else {
        hud.setInspectorVisible(true);
      }
      refreshTrailMapHud();
    } else if (e.key === 'g' || e.key === 'G') {
      applyRegroomNow();
    } else if (e.key === 'h' || e.key === 'H') {
      hud.toggleZenMode();
    } else if (e.code === 'Space' && !sim.isPlayerRiding() && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      hud.togglePlayDay();
    } else if (e.key === 'm' || e.key === 'M') {
      toggleAudioMute();
    } else if (e.key === 'r' || e.key === 'R') {
      setRenderActive(!renderEnabled);
    } else if (e.key === 'Escape' && hud.isZenMode()) {
      hud.setZenMode(false);
    } else if (e.key === 'Escape' && hud.getActiveClickTool() !== 'inspect') {
      hud.setActiveClickTool('inspect', false);
    } else if (e.key === 'Escape' && sim.isPlayerRiding()) {
      exitRideSelfMode(true);
    } else if (e.key === 'Escape' && !e.defaultPrevented && selectedTrailIdx >= 0) {
      selectTrail(-1, true);
    } else if (e.key === '[' || e.key === ']') {
      const steps = SIMULATION_SPEEDS;
      const curIdx = steps.reduce<number>(
        (best, v, i) => (Math.abs(v - sim.factors.simSpeed) < Math.abs(steps[best] - sim.factors.simSpeed) ? i : best),
        1,
      );
      const nextIdx = Math.max(0, Math.min(steps.length - 1, curIdx + (e.key === ']' ? 1 : -1)));
      hud.setSimulationFactorsUi(sim.setSimulationFactors({ simSpeed: steps[nextIdx] }));
    } else if (e.code === 'KeyN' && e.target === canvas) {
      if (sim.isPlayerRiding()) return;
      const next = cameraRig.cycleFollowSkier(sim);
      if (next) selectSkier(next.id, true);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (heldPlayKeys.delete(e.code)) {
      syncPlayerControlInput();
    }
  });

  window.addEventListener('blur', () => {
    if (heldPlayKeys.size > 0) {
      heldPlayKeys.clear();
      syncPlayerControlInput();
    }
  });

  // Canvas Click Raycasting for Rider Inspect & Obstacle Placement
  let downX = 0;
  let downY = 0;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pinProj = new THREE.Vector3();

  const northButton = hudRoot.querySelector<HTMLButtonElement>('#resort-north')!;
  northButton.onclick = () => {
    if (!landscape || cameraRig.getMode() !== 'whole_resort') return;
    northUp = !northUp;
    northButton.textContent = northUp ? 'Face uphill' : 'Face north';
    cameraRig.frameResort(landscape.bounds, northUp ? undefined : landscape.baseDirection);
  };

  hudRoot.querySelector<HTMLButtonElement>('#resort-terrain-ride')!.onclick = async () => {
    const nm = cachedNetworkMods;
    if (!landscape || !pickedLine || !nm?.networkSector.canModel(pickedLine)) return;
    const id = landscape.network.resortId;
    try {
      const spec = nm.networkSector.buildNetworkSector(landscape.network, landscape.terrain, pickedLine);
      const snap = await applyResortSector(id, spec, true);
      if (!snap) return;
      selectTrail(0, true);
      syncUrlToHistory();
    } catch {
      if (sim.sectorTerrain?.spec.resortId === id) describeLandscape('This line has no playable lift area.');
    }
  };

  let hoverRafId = 0;
  let lastHoverEvent: PointerEvent | null = null;
  const clearSlopeHover = (): void => {
    lastHoverEvent = null;
    if (hoverRafId !== 0) {
      cancelAnimationFrame(hoverRafId);
      hoverRafId = 0;
    }
    mountainRenderer.setHoveredTrail(null, -1);
    hud.setHoveredSlope(-1, 0, 0);
    if (canvas.style.cursor === 'pointer') canvas.style.cursor = '';
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    downX = e.clientX;
    downY = e.clientY;
    clearSlopeHover();
  });

  canvas.addEventListener('pointerleave', clearSlopeHover);
  canvas.addEventListener('wheel', clearSlopeHover, { passive: true });

  let cachedCanvasRect: DOMRect | null = null;
  const invalidateCanvasRect = (): void => { cachedCanvasRect = null; };
  const getCanvasRect = (): DOMRect => {
    if (!cachedCanvasRect) cachedCanvasRect = canvas.getBoundingClientRect();
    return cachedCanvasRect;
  };

  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || e.buttons !== 0 || !renderEnabled || sim.isPlayerRiding() ||
        clickTool !== 'inspect' || cameraRig.getMode() === 'whole_resort' || hud.isZenMode()) {
      clearSlopeHover();
      return;
    }
    const camMode = cameraRig.getMode();
    if (camMode !== 'drone' && camMode !== 'crest_cctv') {
      clearSlopeHover();
      return;
    }
    lastHoverEvent = e;
    if (hoverRafId !== 0) return;
    hoverRafId = requestAnimationFrame(() => {
      hoverRafId = 0;
      const ev = lastHoverEvent;
      lastHoverEvent = null;
      if (!ev || !sim.sectorTerrain || sim.isPlayerRiding() || clickTool !== 'inspect') return;
      const rect = getCanvasRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObject(terrain.mesh, false);
      if (hits.length > 0) {
        const pt = hits[0].point;
        const nearIdx = sim.sectorTerrain.findNearestTrail(pt.x, pt.z, 18);
        if (nearIdx >= 0) {
          mountainRenderer.setHoveredTrail(sim.sectorTerrain, nearIdx === selectedTrailIdx ? -1 : nearIdx);
          hud.setHoveredSlope(nearIdx, ev.clientX, ev.clientY);
          canvas.style.cursor = 'pointer';
          markSceneDirty();
          return;
        }
      }
      mountainRenderer.setHoveredTrail(null, -1);
      hud.setHoveredSlope(-1, 0, 0);
      if (canvas.style.cursor === 'pointer') canvas.style.cursor = '';
      markSceneDirty();
    });
  });

  canvas.addEventListener('pointerup', (e) => {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
    if (sim.isPlayerRiding()) return;
    const rect = getCanvasRect();
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    if (cameraRig.getMode() === 'whole_resort') {
      const nm = cachedNetworkMods;
      if (landscape && nm) {
        pickedLine = landscape.featureAt(ndc, camera, rect.height);
        describeLandscape(pickedLine ? [nm.resortNetwork.displayName(pickedLine), pickedLine.grade.replaceAll('_', ' '), nm.resortNetwork.describeMapLine(pickedLine, landscape.terrain),
          nm.networkSector.canModel(pickedLine) ? '' : 'Map only'].filter(Boolean).join(' · ') : undefined);
      }
      return;
    }
    if (clickTool === 'inspect') {
      const hitSkier = mountainRenderer.pickSkierAtNdc(ndc.x, ndc.y, camera, sim.agents);
      if (hitSkier) {
        selectSkier(hitSkier.id, true);
        return;
      }
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObject(terrain.mesh, false);
      if (hits.length > 0 && sim.sectorTerrain) {
        const pt = hits[0].point;
        const nearIdx = sim.sectorTerrain.findNearestTrail(pt.x, pt.z, 18);
        if (nearIdx >= 0) {
          selectTrail(nearIdx === selectedTrailIdx ? -1 : nearIdx, true);
        }
      }
      return;
    }

    if (clickTool === 'slow_sign' || clickTool === 'safety_net') {
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObject(terrain.mesh, false);
      if (hits.length > 0) {
        const pt = hits[0].point;
        sim.addObstacle(clickTool, pt.x, pt.z, 0);
      }
    }
  });

  canvas.addEventListener('dblclick', (e) => {
    if (sim.isPlayerRiding() || clickTool !== 'inspect' || cameraRig.getMode() === 'whole_resort') return;
    const rect = getCanvasRect();
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObject(terrain.mesh, false);
    if (hits.length > 0) {
      const pt = hits[0].point;
      if (selectedTrailIdx >= 0) {
        selectedTrailIdx = -1;
        mountainRenderer.setHighlightedTrail(null, -1);
        hud.setSelectedTrail(-1);
      }
      hud.setActiveCamera('drone');
      cameraRig.flyToWorldPoint(sim, pt.x, pt.z, 72);
      refreshTrailMapHud();
    }
  });

  const resizeViewport = (): void => {
    invalidateCanvasRect();
    const width = hudRoot.clientWidth;
    const height = hudRoot.clientHeight;
    const dpr = scenePixelRatio(width, height);
    if (!width || !height || (width === viewportWidth && height === viewportHeight && renderer.getPixelRatio() === dpr)) return;
    viewportWidth = width;
    viewportHeight = height;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (landscape && cameraRig.getMode() === 'whole_resort') cameraRig.frameResort(landscape.bounds, northUp ? undefined : landscape.baseDirection);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    postPipeline?.setPixelRatio(dpr);
    postPipeline?.resize(width, height);
    if (renderEnabled && urlSyncReady) renderSceneFrame();
  };
  new ResizeObserver(resizeViewport).observe(hudRoot);
  window.addEventListener('resize', resizeViewport);
  window.addEventListener('scroll', invalidateCanvasRect, { passive: true });

  // Expose debug handle for automated checks
  (window as unknown as { __alpineApp?: unknown }).__alpineApp = { sim, cameraRig, terrain, renderer, hud, audio, mountainRenderer, get postPipeline() { return postPipeline; }, resortClockHour, get landscape() { return landscape; } };

  let hudTimer = 0;
  let lastCamX = Number.NaN;
  let lastCamY = Number.NaN;
  let lastCamZ = Number.NaN;
  let lastTgtX = Number.NaN;
  let lastTgtY = Number.NaN;
  let lastTgtZ = Number.NaN;
  cameraRig.controls.addEventListener('change', markSceneDirty);
  window.addEventListener('pointerdown', markSceneDirty, { passive: true });
  window.addEventListener('wheel', markSceneDirty, { passive: true });
  window.addEventListener('keydown', markSceneDirty, { passive: true });
  window.addEventListener('resize', markSceneDirty, { passive: true });
  const occZoneX = new Float32Array(16);
  const occZoneY = new Float32Array(16);
  const occTrailX = new Float32Array(32);
  const occTrailY = new Float32Array(32);
  const trailOrder: number[] = [];
  const camRightXZ = { x: 1, z: 0 };

  const animate = (now: number): void => {
    if (!renderEnabled && playback === 'paused') {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(animate);
    if (document.hidden) {
      lastTime = now;
      return;
    }
    frameCounter++;
    const rawDt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;
    fpsSmoothed += (1 / Math.max(0.001, rawDt) - fpsSmoothed) * 0.08;

    const seconds = playback === 'paused' ? 0 : sim.stepFixed(rawDt, playback === 'day').seconds;
    const alpha = sim.getRenderAlpha();
    if (playback !== 'paused' && sim.conditions.selectedHour < 16) {
      // One physics second is one resort second, regardless of the playback speed.
      elapsedPlaySeconds += seconds;
      const nextHour = sim.conditions.selectedHour + elapsedPlaySeconds / SECONDS_PER_RESORT_HOUR;
      if (nextHour >= 16 || Math.round(nextHour * 60) > Math.round(sim.conditions.selectedHour * 60)) {
        flushDayClock();
        if (sim.conditions.selectedHour >= 16 && playback === 'day') {
          setPlayback('paused');
          syncUrlToHistory();
        }
      }
    }

    if (sim.isPlayerRiding() && sim.playerLapSeq !== lastReportedPlayerLapSeq) {
      lastReportedPlayerLapSeq = sim.playerLapSeq;
      heldPlayKeys.clear();
      const summary = sim.getLastPlayerLapSummary();
      if (summary) hud.showPlayerLapSummary(summary);
    }
    if (!renderEnabled) {
      sim.sprayQueue.length = 0;
      return;
    }
    const camModeNow = cameraRig.getMode();
    const viewingMountain = camModeNow === 'whole_resort' && !!landscape;
    cameraRig.update(sim, rawDt, alpha);
    const camMoved =
      Math.abs(camera.position.x - lastCamX) > 1e-4 ||
      Math.abs(camera.position.y - lastCamY) > 1e-4 ||
      Math.abs(camera.position.z - lastCamZ) > 1e-4 ||
      Math.abs(cameraRig.controls.target.x - lastTgtX) > 1e-4 ||
      Math.abs(cameraRig.controls.target.y - lastTgtY) > 1e-4 ||
      Math.abs(cameraRig.controls.target.z - lastTgtZ) > 1e-4;
    if (playback === 'paused' && !camMoved && !cameraRig.isTransitioning()) {
      const fallingSnow = !viewingMountain && sim.snowfallRate > 0.02;
      if (pausedDirtyFrames > 0) {
        pausedDirtyFrames--;
      } else if (!fallingSnow || (frameCounter & 3) !== 0) {
        return;
      }
    }
    lastCamX = camera.position.x;
    lastCamY = camera.position.y;
    lastCamZ = camera.position.z;
    lastTgtX = cameraRig.controls.target.x;
    lastTgtY = cameraRig.controls.target.y;
    lastTgtZ = cameraRig.controls.target.z;

    const isRiderCam = camModeNow === 'follow' || camModeNow === 'ski_pov';
    const povAgentId = camModeNow === 'ski_pov' ? cameraRig.getActiveFollowAgentId(sim) : -1;
    const showRing = hud.isInspectorVisible() && !isRiderCam;
    const overview = camModeNow === 'drone' || camModeNow === 'crest_cctv';
    // Projected two-metre figure below six CSS pixels: keep its moving marker.
    const detailDistance = activePerformanceMode === 'high' ? Infinity :
      viewportHeight / (6 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    if (viewingMountain) {
      sim.sprayQueue.length = 0;
    } else {
      terrain.syncTextures(seconds);
      mountainRenderer.update(sim, seconds, isNight, showRing, alpha, povAgentId, overview, camera.position, detailDistance);
      atmosphere.updateWeatherParticles(playback === 'paused' ? rawDt * 0.55 : seconds, camera.position);
    }
    const rx = camera.matrixWorld.elements[0];
    const rz = camera.matrixWorld.elements[2];
    const rLen = Math.hypot(rx, rz) || 1;
    camRightXZ.x = rx / rLen;
    camRightXZ.z = rz / rLen;
    audio?.update(sim, camModeNow, camera.position, camRightXZ, rawDt);
    if (activePerformanceMode === 'balanced' && seconds > 0 && (frameCounter & 3) === 0) {
      renderer.shadowMap.needsUpdate = true;
    }

    // Project 3D Elevation Zone & Trail Pins cleanly inside the open viewport (zero-GC typed arrays)
    const showPins = camModeNow !== 'whole_resort' && hud.arePinsVisible() && !isRiderCam && !hud.isZenMode();
    const vw = viewportWidth;
    const vh = viewportHeight;
    const leftPinPad = vw < 640 ? Math.min(112, Math.max(88, Math.round(vw * 0.28))) : 128;
    const rightPinPad = hud.isDrawerOpen() && vw >= 900 ? 404 : vw < 640 ? Math.min(110, Math.max(96, Math.round(vw * 0.28))) : 108;
    const mapAvoid = hud.getTrailMapAvoidRect();
    let occZoneCount = 0;
    for (const zc of sim.conditions.snapshot.zones) {
      if (!showPins) {
        hud.updateZonePinPosition(zc.id, 0, 0, false);
        continue;
      }
      pinProj.set(zc.worldX, zc.worldY, zc.worldZ).project(camera);
      const inFront = pinProj.z >= -1 && pinProj.z <= 1;
      const sx = (pinProj.x * 0.5 + 0.5) * vw;
      const sy = (-pinProj.y * 0.5 + 0.5) * vh;
      let clampedX = Math.min(Math.max(sx, leftPinPad), Math.max(leftPinPad + 6, vw - rightPinPad));
      let clampedY = Math.min(Math.max(sy, 92), Math.max(110, vh - 135));
      if (clampedX < mapAvoid.right + 110 && clampedY < mapAvoid.bottom + 84) {
        clampedX = Math.max(clampedX, Math.min(vw - rightPinPad, mapAvoid.right + 114));
      }
      for (let zi = 0; zi < occZoneCount; zi++) {
        if (Math.abs(clampedX - occZoneX[zi]) < 210 && Math.abs(clampedY - occZoneY[zi]) < 34) {
          clampedY = occZoneY[zi] + 34 <= vh - 135 ? occZoneY[zi] + 34 : Math.max(92, occZoneY[zi] - 36);
        }
      }
      const onScreen = inFront && sx > -120 && sx < vw + 80 && sy > -40 && sy < vh + 80;
      hud.updateZonePinPosition(zc.id, clampedX, clampedY, onScreen);
      if (onScreen && occZoneCount < occZoneX.length) {
        occZoneX[occZoneCount] = clampedX;
        occZoneY[occZoneCount++] = clampedY;
      }
    }
    const peak = sim.snowField.strongestMogul;
    let occTrailCount = 0;
    if (peak && showPins) {
      pinProj.set(peak.x, sim.getElevationAt(peak.x, peak.z) + peak.heightM, peak.z).project(camera);
      const inFront = pinProj.z >= -1 && pinProj.z <= 1;
      const sx = (pinProj.x + 1) * vw * 0.5;
      const sy = (1 - pinProj.y) * vh * 0.5;
      let mx = Math.min(Math.max(sx, 108), Math.max(115, vw - rightPinPad));
      let my = Math.min(Math.max(sy, 112), Math.max(130, vh - 148));
      if (mx < mapAvoid.right + 75 && my < mapAvoid.bottom + 20) {
        mx = Math.max(mx, Math.min(vw - rightPinPad, mapAvoid.right + 80));
      }
      for (let zi = 0; zi < occZoneCount; zi++) {
        if (Math.abs(mx - occZoneX[zi]) < 135 && Math.abs(my - occZoneY[zi]) < 58) {
          my = occZoneY[zi] + 42 <= vh - 148 ? occZoneY[zi] + 42 : Math.max(112, occZoneY[zi] - 54);
        }
      }
      const onScreen = inFront && sx > 0 && sx < vw && sy > 0 && sy < vh;
      hud.updateMogulPin(mx, my, onScreen, peak.heightM);
      if (onScreen && occZoneCount < occZoneX.length) {
        occZoneX[occZoneCount] = mx;
        occZoneY[occZoneCount++] = my;
      }
    } else {
      hud.updateMogulPin(0, 0, false, 0);
    }

    const trailCallouts = sim.sectorTerrain?.trailCallouts ?? [];
    trailOrder.length = trailCallouts.length;
    for (let idx = 0; idx < trailCallouts.length; idx++) trailOrder[idx] = idx;
    if (selectedTrailIdx >= 0) {
      let selCalloutPos = -1;
      for (let idx = 0; idx < trailCallouts.length; idx++) {
        if (trailCallouts[idx].trailIdx === selectedTrailIdx) {
          selCalloutPos = idx;
          break;
        }
      }
      if (selCalloutPos > 0) {
        for (let idx = selCalloutPos; idx > 0; idx--) {
          trailOrder[idx] = trailOrder[idx - 1];
        }
        trailOrder[0] = selCalloutPos;
      }
    }
    for (let ti = 0; ti < trailOrder.length; ti++) {
      const i = trailOrder[ti];
      if (!showPins) {
        hud.updateTrailPinPosition(i, 0, 0, false);
        continue;
      }
      const tc = trailCallouts[i];
      pinProj.set(tc.worldX, tc.worldY + 4.5, tc.worldZ).project(camera);
      const inFront = pinProj.z >= -1 && pinProj.z <= 1;
      const sx = (pinProj.x * 0.5 + 0.5) * vw;
      const sy = (-pinProj.y * 0.5 + 0.5) * vh;
      const inMapBox = sx < mapAvoid.right + 72 && sy < mapAvoid.bottom + 20;
      const inBounds = inFront && !inMapBox && sx >= 108 && sx <= vw - rightPinPad && sy >= 112 && sy <= vh - 152;
      let overlaps = false;
      if (inBounds) {
        for (let zi = 0; zi < occZoneCount; zi++) {
          if (Math.abs(sx - occZoneX[zi]) < 172 && Math.abs(sy - occZoneY[zi]) < 56) {
            overlaps = true;
            break;
          }
        }
        if (!overlaps) {
          for (let ri = 0; ri < occTrailCount; ri++) {
            if (Math.abs(sx - occTrailX[ri]) < 132 && Math.abs(sy - occTrailY[ri]) < 34) {
              overlaps = true;
              break;
            }
          }
        }
      }
      if (inBounds && !overlaps) {
        hud.updateTrailPinPosition(i, sx, sy, true);
        if (occTrailCount < occTrailX.length) {
          occTrailX[occTrailCount] = sx;
          occTrailY[occTrailCount++] = sy;
        }
      } else {
        hud.updateTrailPinPosition(i, 0, 0, false);
      }
    }

    hudTimer += rawDt;
    if (hudTimer >= 0.14) {
      hudTimer = 0;
      hud.updateTelemetry(sim.getTelemetry(), fpsSmoothed, sim.lift.singlesLineOpen);
      if (audio) hud.updateAudioActivity(audio.getDiagnostics());
      const activeSkier = sim.selectedSkierId >= 0 ? sim.agents[sim.selectedSkierId] ?? null : null;
      hud.updateInspector(activeSkier);
      if (sim.isPlayerRiding()) {
        hud.updateRideSelfBanner(sim.agents[sim.playerAgentId] ?? null, camModeNow, sim.getCurrentPlayerLapVertM());
      }
      hud.setBestTrailHighlight(sim.getBestTrailForProfile(hud.getRiderProfile()));
      hud.updateTrailConditionDots(sim.getAllTrailConditionTiers());
      syncSkierCountsHud();
      refreshTrailMapHud();
    }

    renderSceneFrame();
  };

  animateFrame = animate;
  if (renderEnabled) {
    markSceneDirty();
    renderSceneFrame();
  }
  rafId = requestAnimationFrame(animate);
}
