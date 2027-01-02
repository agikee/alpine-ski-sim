# Region-first simulator scorecard

Open the [region picker](http://localhost:5189/) or [High1 at 10:00 resort time](http://localhost:5189/?resort=kr-high1&wx=cold_powder&hour=10). The desktop and phone journeys use the same shared engine. The [engineering checklist](region-first-simulator-goal.md) includes the goal prompt.

## Entry and reporting

| Measured journey | Earlier build | Region-first build |
| --- | ---: | ---: |
| First clickable resort on a cold phone, p75 | 11.23 s | 0.61 s |
| First clickable resort on a cold desktop, p75 | 11.19 s | 0.60 s |
| Completed compressed responses through first choice | 562,223 B | 13,440 B |
| Kirkwood selection to interactive mountain on a cold phone, p75 | 2.12 s | 13.12 s |
| Kirkwood selection to interactive mountain on a cold desktop, p75 | 2.08 s | 12.92 s |

The picker moves the mountain download behind an explicit selection. Ten visits per build and viewport used 150 ms latency, 1.6 Mbps and 4× CPU slowdown. The entry benchmark includes its measurement procedure and browser metadata. [Entry benchmark](../scripts/benchmark-entry.mjs)

A verified skier can select **Report snow → Firm or icy → Send** on the current trail. A browser in California reported a Korean observation for the next calendar date. A lost response and an expired session produced one persisted observation and one batch input. The test used a temporary database. Public reporting still follows the Heavenly invitation policy. [Report journey](../tests/browser/snowReport.e2e.mjs)

### Cold mountain entry after selecting a resort

The simulator now builds the snow grid, seeds riders and draws terrain on the chosen sector from the first frame. The previous opening sequence built a generic mountain, advanced its crowd for 180 physics steps and replaced it all. On the first desktop trace, the selected Kirkwood terrain request started 3.71 seconds after the click, down from 9.52 seconds.

| Kirkwood cold visit | Previous median / p75 | Direct opening median / p75 |
| --- | ---: | ---: |
| Phone, selection to interactive mountain | 11.71 / 11.74 s | 6.50 / 6.54 s |
| Desktop, selection to interactive mountain | 11.71 / 11.72 s | 6.60 / 6.70 s |
| Phone, first clickable choice | 0.57 / 0.58 s | 0.57 / 0.59 s |
| Desktop, first clickable choice | 0.57 / 0.59 s | 0.57 / 0.58 s |

This paired rerun used ten cold visits for each build and viewport, Chromium 159, 4× CPU slowdown, 150 ms latency and 1.6 Mbps of shared download bandwidth. The picker transferred 13,439 compressed bytes through the first choice. The remaining delay includes the first download of the simulator and Three.js.

The frozen builds returned identical forecast snapshots, trail ratings, terrain vertices, piste masks and flow textures at Kirkwood, High1, Zao’s Chuo transfer and the default area used by an unavailable Zao transfer link. Individual riders and chairs can open at different positions because the animation clock now starts on the selected mountain. Regression checks compare all rider positions and chair states at 08:00 and 10:15 for a direct opening and an in-app sector change. [Entry benchmark](../scripts/benchmark-entry.mjs) · [Simulation checks](../tests/riderTimeline.test.ts)

### December 8, 2026 cold mountain-entry JS bundle split

The previous production build bundled all non-Three.js simulator code, resort catalog metadata, HUD, whole-resort trail map, audio engine, snapshot exporter, physics benchmark, and Heavenly's 66 kB sector into a single `dist/assets/main-*.js` chunk (`1,218.88 kB` raw / `379.32 kB` gzipped), triggering Vite's `> 800 kB` chunk-size warning.

Splitting non-startup features behind dynamic `import()` (`heavenly-tahoe.ts`, `ResortNetworkMap.ts`, `networkSector.ts`, `resortNetwork.ts`, `AlpineAudio.ts`, `MappedMountain.ts`, `TrailReportForm.ts`, `SnapshotCardExporter.ts`, `ResortPhysicsBenchmark.ts`) and organizing core startup bundles via `manualChunks` in `vite.config.ts` (`sim-engine`, `resort-catalog`, `alpine-hud`, `render-engine`, `three-vendor`, `vite-preload`) eliminates the chunk-size warning completely and trims cold non-Heavenly mountain startup by **`137.4 kB` raw / `69.6 kB` gzipped (`-18.3%` gz)** while keeping `/` landing (`index-*.js` + `vite-preload`) at **`50.9 kB` raw / `12.5 kB` gzipped** with zero heavy modulepreloads:

| Production bundle chunk | Before (raw / gzip) | After (raw / gzip) | Loaded on cold entry? |
| --- | ---: | ---: | --- |
| `index-*.js` (+ `vite-preload`) | 50.80 / 12.40 kB | **50.9 / 12.5 kB** | `/` landing only |
| `main-*.js` | 1,218.88 / 379.32 kB | **32.42 / 11.64 kB** | Cold 3D mountain entry |
| `sim-engine-*.js` | *(in main)* | **325.07 / 107.88 kB** | Cold 3D mountain entry |
| `resort-catalog-*.js` | *(in main)* | **325.55 / 78.71 kB** | Cold 3D mountain entry |
| `alpine-hud-*.js` | *(in main)* | **240.80 / 65.22 kB** | Cold 3D mountain entry |
| `render-engine-*.js` | *(in main)* | **157.27 / 45.87 kB** | Cold 3D mountain entry |
| `three-vendor-*.js` | 603.05 / 148.61 kB | **603.05 / 148.61 kB** | Cold 3D mountain entry |
| **Non-Three cold mountain startup total** | **1,218.88 / 379.32 kB** | **1,082.1 / 309.9 kB** | **−136.8 kB raw / −69.4 kB gz (−18.3% gz)** |
| Lazy on-demand chunks (`heavenly-tahoe`, `ResortNetworkMap`, `networkSector`, `resortNetwork`, `AlpineAudio`, `MappedMountain`, `TrailReportForm`, `SnapshotCardExporter`, `ResortPhysicsBenchmark`) | *(in main)* | **150.3 / 77.2 kB** | Deferred until feature/resort opened |

### December 18, 2026 client catalog metadata trim (`scripts/client-catalog-trim.mjs`)

Browser builds (`pnpm build` / `pnpm build:beta`) previously bundled server-only and importer-only JSON keys inside `dist/assets/resort-catalog-*.js` (`config/mapped-resorts.json` `areas[*].areaIds` 40-char SHA-1 hash arrays + `snapshot`, `imported-resorts.json` non-UI `operations` polling configs, server-only `station` fields, and `catalog.mapId`/`geoNamesId`). Stripping those dead client fields via a build-only Vite plugin (`scripts/client-catalog-trim.mjs`, verified 100% semantically identical across all 287 resorts in `tests/clientCatalogTrim.test.mjs` while keeping on-disk JSON files and server/Vitest inputs byte-for-byte unchanged) cuts `resort-catalog-*.js` from **`317.9 KB` raw (`76.9 KB` gz) → `279.9 KB` raw (`61.1 KB` gz)** (**−38.0 KB raw / −15.8 KB gz, −20.5% gz**).

### January 2, 2027 cold mountain-entry optimization (SPA transition, lazy postprocessing, deferred landscape)

Four startup-path cuts reduced cold Kirkwood selection-to-interactive-mountain latency and transfer volume under the standard throttled benchmark (`scripts/benchmark-entry.mjs`, 150 ms latency, 1.6 Mbps shared wire, 4× CPU slowdown, 3 paired desktop & mobile visits):
- In-page SPA transition from the `/` resort directory into `?resort=<id>` (`src/landing/entry.ts`), eliminating the duplicate HTML/JS/CSS/font reload on resort selection.
- Lazy dynamic `import()` for `PostProcessingPipeline.ts` and Three.js `postprocessing`/`shaders` modules (`vite.config.ts`, `src/main.ts`), splitting `21.5 kB` raw (`5.5 kB` gz) and multi-pass bloom GPU allocation off the cold `fast`/`balanced` startup path.
- Overlapping sector loading (`loadOpeningSector`) with WebGL context setup, fetching only the active resort's forecast first (deferring regional peers), deferring distant whole-resort `loadLandscape` until after first frames, and removing a redundant cold-boot `syncAllConditionsToRender` pass.

| Kirkwood cold visit (paired 3-visit median) | Before (`7486297`) | After | Delta |
| --- | ---: | ---: | ---: |
| Desktop, selection to interactive mountain | 6,792 ms | **6,105 ms** | **−687 ms (−10.1%)** |
| Mobile, selection to interactive mountain | 6,573 ms | **5,908 ms** | **−665 ms (−10.1%)** |
| Cold mountain-entry requests | 29 | **14** | **−15 (−51.7%)** |
| Cold mountain-entry compressed bytes | 741,784 B | **666,183 B** | **−75.6 kB (−10.2%)** |
| Landing bytes through first choice | 16,179 B | **16,287 B** | +108 B |

## Mountain graphics and playback

Both views use six shared surface categories. On the map, patterns indicate modeled snow, shields indicate difficulty, and text identifies operating status. The three camera scenes cover morning light, afternoon shade and low visibility with red-green color vision deficiency emulation. The panoramic and close views use the same simulation coordinates. On a phone, the six-item key fits above the single-row navigation bar. The station platform has a contrasting deck edge. [Surface palette](../src/render/terrainLayers.ts) · [Camera and clock checks](../tests/browser/mountainGraphics.e2e.mjs)

Eight deterministic pairings of playback rate and mode reached identical rider poses, chair positions and queues after equal resort time. The pause, hidden-tab, resume and mid-play seek checks include physical positions and the displayed clock. Advancing an unvisited hour on the slider still uses the existing coarse journey reconstruction between checkpoints. [Rider clock tests](../tests/riderTimeline.test.ts)

The balanced renderer now draws distant riders as points at their interpolated positions, caps high-density pixel cost, and renders directly to the canvas. The high setting retains the optical passes. The GPU resources stabilized at 42 geometries and 9 textures across six switches between Kirkwood and Heavenly. The previous balanced scene held 22 textures. The HTML interface stays at native display resolution.

### Frame pacing

| Display and scene | Riders | Frame interval p95 before → after | Second full-scene pass |
| --- | ---: | ---: | ---: |
| 2560 × 1440, DPR 2, day playing | 80 | 22.9 → 17.8 ms | 22.3 → 17.6 ms |
| 2560 × 1440, DPR 2, day playing | 320 | **37.1 → 19.4 ms** | **26.9 → 19.3 ms** |
| 2560 × 1440, DPR 2, paused camera sweep | 320 | 21.1 → 18.5 ms | 20.9 → 18.4 ms |
| 1440 × 900, DPR 1.5, paused camera sweep | 320 | 22.5 → 21.0 ms | 20.3 → 20.3 ms |

The slowest baseline scene improved 48% on the first full-scene pass and 28% on the repeat. The laptop sweep had a smaller gain. The native-resolution UI remained in place while the balanced 3D framebuffer on the large display went from 3628 × 2304 to 2268 × 1440.

Chromium 159.0.8154.6 ran the frozen production builds, Kirkwood, bluebird weather and a 10:00 start. Each scene warmed for ten frames and collected 45 frame intervals, synchronizing GPU completion with a one-pixel readback. Individual passes omitted terrain, trees, shadows, riders, carriers and postprocessing to measure their contributions, followed by another full-scene pass. The moving camera uses a fixed orbit on a paused mountain. The playing scene uses a fixed camera. To reproduce, pass a built directory, output path, `render` or `playback`, and `laptop` or `retina` to the [graphics benchmark](../scripts/benchmark-graphics.mjs).

## Station clearances and rider routes

The collision footprint on compressed transfer maps included an unscaled rider radius. The formerly blocked strip was visible between the rider and the station. Each probe tests a rider center 15 cm either side of physical contact. Across six resorts and three additional transfer sectors, **72 of 156 clear approaches were blocked before the correction and zero afterward**. All 156 probes on the contact side still registered. The 72 corrected approaches were on the three compressed Furano and Zao transfer sectors. Seated skier and snowboarder meshes now use the same scale as their carrier. [Clearance replay](../scripts/lap-timing/terminal-clearance.mjs) · [Collision tests](../tests/slopeContacts.test.ts)

All **344 declared return routes** passed solo and eight-rider replay before and after. The 264-resort catalog contains 245 resorts with at least one declared return. A second stress run spanned Alpensia, High1, Furano, Caberfae Peaks and Kicking Horse. Across eight areas and three cohorts, 327 of 328 returned inside the time limit in both runs. The sole late rider had passed all three gates and was 442 m short of the base on the 7.1 km Golden Eagle descent when the 3,109-second check ended. None of the 24 cohorts recorded a station penetration, a sustained downhill overlap, a two-minute stall, a remote enqueue or a skipped approach. Chair duration matched the available timing reference to the nearest second in all nine cohorts with a reference. These are simulated departures and arrivals. [Route replay](../scripts/lap-timing/resort.mjs) · [Diagnostic definitions](../scripts/lap-timing/route-trace.mjs)

The independent Canyon GPS holdout remains sparse. The recent full-lap median in this replay was 7 min 39 s, compared with 10 min 52 s over three recorded laps. Trip-planning estimates retain that uncertainty. [Lap validation and original GPS evidence](lap-timing.md)

## Snow depth and lift demand

The frozen candidate uses morning station depth and within-day weather changes. The same held-out station-hours also scored the current engine, direct weather-grid depth and simple persistence of morning depth. The fitting period ended in April 2025. Scoring covered December 2025 through April 2026. Four regional station anchors were available for this offline trial. Its results depend on having that morning observation.

Across **15,861 distinct gauge-hours, 151 dates and 14 stations**, mean absolute depth error was 2.19 cm for the candidate, 17.39 cm for the current estimate, 30.44 cm for weather alone and 1.97 cm for morning-depth persistence. The candidate increased error at eight of the 16 scored resorts. **The current production model is retained.** Several resorts share a station, so the pooled result counts each gauge-hour once. Station depth does not establish the surface a skier encounters on an individual run. Other resorts lack a comparable scored sample. [Holdout evaluator](../scripts/evaluate-daytime-depth.mjs)

| Resort ID | Paired resort-hours | Candidate MAE, cm | Current MAE, cm | Weather-only MAE, cm |
| --- | ---: | ---: | ---: | ---: |
| heavenly-tahoe | 1,207 | 1.98 | 1.59 | 5.30 |
| palisades-tahoe | 1,205 | 2.93 | 1.92 | 41.54 |
| kirkwood-tahoe | 1,208 | 2.50 | 1.61 | 21.36 |
| northstar-tahoe | 1,059 | 1.66 | 1.19 | 14.90 |
| mammoth-ca | 1,208 | 2.60 | 2.04 | 37.23 |
| june-ca | 533 | 2.69 | 84.28 | 81.75 |
| whistler-bc | 1,208 | 2.57 | 127.87 | 131.81 |
| niseko-jp | 1,152 | 1.52 | 13.41 | 13.09 |
| furano-jp | 1,208 | 0.96 | 9.03 | 9.04 |
| epic-breckenridge-co | 1,095 | 1.63 | 1.42 | 3.88 |
| ikon-wp | 1,206 | 1.77 | 5.60 | 9.86 |
| epic-keystone-co | 1,181 | 1.37 | 6.27 | 15.84 |
| ikon-bri | 1,204 | 5.18 | 4.48 | 37.01 |
| ikon-sol | 1,204 | 4.99 | 24.73 | 20.02 |
| epic-vail-co | 1,187 | 1.53 | 8.27 | 39.90 |
| ikon-aba | 1,181 | 1.36 | 1.30 | 6.34 |

For lift waits, the day planner reports the middle 80% of the latest simulated boarding waits once it has ten samples. Sparse demand shows an explicit insufficient-sample message. The Canyon Express test accounts for every waiting, seated and unloaded rider and checks the dispatch ceiling for a four-seat chair rated at 2,600 passengers per hour. [Capacity and ride-time test](../tests/liftTiming.test.ts)

## Verification

| Check | Observed result |
| --- | --- |
| TypeScript and production build | Passed |
| Shared engine, UI support and backend | 529 unit and integration tests passed |
| Full browser suite | 133 passed in the final run |
| Staged public edition | Four region, failure, direct-link and mobile journeys passed |
| GPS lap replay and declared-return audit | Completed, 344 of 344 declared routes passed |
| Local server | Frontend on 5189 and reporting backend on 5191 both responded |

## Reproduction

Run these from the repository root with the detached development server available on port 5189.

```sh
pnpm dev:status
pnpm build
pnpm test
pnpm test:browser
pnpm validate:laps
pnpm --silent validate:resort-laps --all --declared
pnpm --silent validate:resort-laps --diagnostics --crowd 32 kr-alpensia kr-high1 furano-jp ikon-caberfae-peaks epic-kicking-horse-bc
node --experimental-transform-types scripts/lap-timing/terminal-clearance.mjs kr-alpensia kr-high1 ikon-caberfae-peaks furano-jp zao-onsen-jp epic-kicking-horse-bc
node --experimental-transform-types scripts/evaluate-daytime-depth.mjs
```

To verify the public catalog locally, run the following with the detached dev server running. The test intercepts requests with the staged release assets and uses a separate browser context per scenario.

```sh
node --input-type=module -e "import {resolve} from 'node:path'; import {buildPublicMaps} from './scripts/build-public-maps.mjs'; await buildPublicMaps(resolve('ops/region-first/public-stage'))"
ALPINE_BROWSER_STAGE="$PWD/ops/region-first/public-stage" pnpm exec playwright test tests/browser/regionLanding.e2e.mjs
```

The extra crowded replay returns a nonzero exit for the late Golden Eagle rider. Declared-route acceptance uses the solo and eight-rider checks. Captures, benchmark JSON and run logs from this local pass are in `ops/region-first/`.
