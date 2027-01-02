# Snow on the Slopes — Autonomous Improvement Log

Branch: `polish/autonomous-ux-perf-pass` (branched from `dev` @ `aced4a5`)  
Campaign Started: `2027-01-02 03:09 PST`

## Baseline Metrics (`aced4a5`)
- `dist/assets/main-*.css`: `244 KB` (`src/style.css` 6,398 lines + `src/ui/mountain-atlas.css` 6,133 lines = 12,531 lines)
- `dist/assets/alpine-hud-*.js`: `295 KB`
- `dist/assets/main-*.js`: `44 KB`
- `dist/assets/index-*.js`: `54 KB`
- Vitest: `96` files / `736` tests passing
- Map alignment (`pnpm self-check`): `25,147/25,147` runs, `4,108/4,108` lifts (`0` failures)

---

## Completed Cycles

### Cycle 1 — Layout-Matching Skeletons & Delayed Loading Indicators (`Speed` / `Smooth UX`)
- **Timestamp**: `2027-01-02 03:12 PST`
- **What changed & why**:
  - Replaced collapsing text loading states in Compare (`#picker-compare-status`) and 5-Day Storm Matrix (`#compare-five-day-panel`) with layout-matching alpine-paper skeletons (zero modal height jump / CLS) plus a `200ms` delay before showing loading skeletons on warm switches so fast cached transitions never flash.
  - Added an inline `Retry` button to offline/empty 5-Day Matrix states (`[data-fiveday-retry]`).
  - Added a `200ms`-delayed subtle shimmer state on `.network-map-frame.is-loading` during uncached Trail Map / DEM loads, honoring `@media (prefers-reduced-motion: reduce)`.
- **Files**: `src/ui/AlpineHud.ts`, `src/ui/AlpineTelemetryWidgets.ts`, `src/ui/ResortNetworkMap.ts`, `src/ui/mountain-atlas.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, Playwright Compare + Keystone E2E (`2/2` passed), live desktop (`1280×800`) & mobile (`390×844`) skeleton + hydrated screenshots verified (`0` console/page errors, `0` horizontal overflow).

### Cycle 2 — Non-Blocking Undo Toasts & Inline Form Validation (`Forgiving Flows`)
- **Timestamp**: `2027-01-02 03:19 PST`
- **What changed & why**:
  - Added accessible `UndoToast.ts` (role=`status`, `aria-live="polite"`, pause on hover/focus, `Escape` dismissal, `prefers-reduced-motion`) excluded from `alpine-hud` chunk so the cold Landing Page stays lightweight.
  - Wired non-blocking **Undo** actions for unstarring a mountain from **My Mountains** (Landing Page & 3D sidebar), resetting custom weather overrides to live forecast, and clearing placed slope obstacles (`sim.addObstacle` restore).
  - Positioned simulator Undo toast cleanly in open sky (`top: 16px` desktop, `top: 178px` mobile full-width) after catching dark-on-dark `.forecast-dock` overlap and mobile shrink-wrap during screenshot QA.
  - Replaced native browser `reportValidity()` popups in `TrailReportForm.ts` / `trailReportMarkup.ts` (`<form novalidate>`) with inline non-blocking validation that sets `aria-invalid`, highlights the offending field/group, focuses it, and clears immediately on edit.
- **Files**: `src/ui/UndoToast.ts`, `src/ui/trailReportMarkup.ts`, `src/ui/TrailReportForm.ts`, `src/main.ts`, `src/landing/entry.ts`, `src/landing/landing.css`, `src/ui/mountain-atlas.css`, `vite.config.ts`, `tests/undoToast.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`undoToast.test.ts` + `sprint2ScaleAndRetention.test.ts` `7/7`), Playwright (`regionLanding.e2e.mjs` + `snowReport.e2e.mjs` `7/7`), live desktop (`1280×800`) & mobile (`390×844`) Undo toast screenshots verified (`0` console/page errors, `0` overflow, `toastBottom: 236 < dockTop: 511`).
- **Bundle note**: `alpine-hud` unchanged (`304.8 KB`); `main` `+0.7 KB` (`45.96 KB`); `index` `+1.7 KB` (`56.83 KB`).

### Cycle 3 — Async Race Guards & Structured Retry States (`Reliability`)
- **Timestamp**: `2027-01-02 03:21 PST`
- **What changed & why**:
  - Added monotonic request sequence guards (`fiveDayReqSeq`, `savedCompareReqSeq`, and same-resort `liveRequestSeq` in `onOpenResortOnDay`) in `src/main.ts` so rapid Compare region switches or `My Mountains` toggles never let stale responses dismiss a newer skeleton or trigger redundant Open-Meteo calls.
  - Updated `AlpineHud.showComparisonStatus` to accept `retryAction?: RegionId | (() => void)` and fixed `My Mountains` offline errors so they render an explicit `Retry` button (`() => this.refreshCompareSavedView()`) instead of accidentally rendering as a loading skeleton.
  - Added `tests/asyncRaceGuards.test.ts` covering loading skeleton, offline retry state, populated 5-Day matrix, and monotonic sequence guards.
- **Files**: `src/main.ts`, `src/ui/AlpineHud.ts`, `tests/asyncRaceGuards.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`asyncRaceGuards.test.ts`, `liveResortFeed.test.ts`, `offlineResilience.test.ts` `105/105`), Playwright (`Compare` + `Keystone atlas` `2/2`), live rapid switch (`Tahoe → Korea → French Alps` rendered all 5 French Alps rows) + offline BC Coast `Retry` button screenshots verified on desktop (`1280×800`) and mobile (`390×844`) with `0` console/page errors and `0` horizontal overflow.
- **Bundle note**: `main` `46.16 KB` (`+0.2 KB`); `alpine-hud` `304.82 KB` (`+0.06 KB`).

### Cycle 4 — Intent Prefetching & `content-visibility: auto` (`Speed` / `Smooth UX`)
- **Timestamp**: `2027-01-02 03:29 PST`
- **What changed & why**:
  - Added `src/ui/intentPrefetch.ts` (`createIntentPrefetcher`) with `80ms` intent delay, pointer-leave cancellation, per-key deduplication, and offline / `Save-Data` guards (simulator-only; zero overhead on cold Landing Page).
  - Added silent `ResortNetworkMap.prefetch()` (warms `loadNetwork(id)` without mutating DOM or triggering loading states) and wired hover/focus intent prefetching in `AlpineHud.ts` for Compare cards (`[data-resort]`), Browse rows (`[data-open-resort]`), `#btn-trail-collapse`, and `#atlas-terrain`.
  - Added `onPrefetchResort` in `src/main.ts` calling `loadBakedSectorSpec(resortId)`.
  - Added `content-visibility: auto` + `contain-intrinsic-size` on `#directory-shell .resort-entry` (`54px`), `.resort-picker-dialog .resort-browse-row` (`48px`), and `.network-row` (`40px`) for faster layout/paint on long resort and trail lists.
  - Added `tests/intentPrefetch.test.ts` covering delay, cancel, replace, dedupe, and offline / `Save-Data` gating.
- **Files**: `src/ui/intentPrefetch.ts`, `src/ui/ResortNetworkMap.ts`, `src/ui/AlpineHud.ts`, `src/main.ts`, `src/landing/landing.css`, `src/ui/mountain-atlas.css`, `tests/intentPrefetch.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, full Vitest (`99/99` files, `744/744` tests), `pnpm self-check` (`25,147/25,147` runs, `4,108/4,108` lifts), Playwright (`regionLanding` + `mountainGraphics` `11/11`). Live QA verified `coldBad: []`, hover prefetch of `ResortNetworkMap.ts` + `heavenly-tahoe.json` and `palisades-tahoe.ts`, `contentVisibility: auto` on `287` landing rows / browse rows / `24` trail map rows, and desktop/mobile screenshots (`0` errors, `0` overflow).
- **Bundle note**: `index` unchanged (`56.83 KB`, gzip `14.19 KB`); `ResortNetworkMap` stayed lazy (`29 KB`); `alpine-hud` `306.83 KB` (`+2.0 KB`).

### Cycle 5 — Bypass Skip Link, Active `<main>` Landmark, Dialog Focus Traps & Roving Arrow Navigation (`Reliability & a11y`)
- **Timestamp**: `2027-01-02 03:34 PST`
- **What changed & why**:
  - Set `role="main"` on `#alpine-canvas` inside `bootstrap()` so the 3D simulator workspace has an active main landmark without touching the cold Landing Page (`<main id="directory-shell">`).
  - Added high-contrast cobalt/lime `#skip-to-controls` ("Skip to forecast timeline") link at the top of `#hud-root` (with `prefers-reduced-motion` support) so keyboard users can bypass the entire `<header>`/`<nav>` sidebar into `#forecast-dock` while preserving the existing first-`Tab` contract on `#alpine-canvas`.
  - Added `src/ui/focusTrap.ts` (`getFocusableElements`, `createFocusTrap`) and wired it with `aria-modal="true"` into `#scale-guide-popover` (restoring focus to the exact opener, fixing the bug where opening from `#btn-forecast-verification` restored to Settings) and `#ride-results` (Escape exits via `onReturnToOverview`).
  - Added `src/ui/rovingFocus.ts` (`bindHorizontalArrowNav`) and wired `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation across `#compare-day-switch`, `.compare-crowd-group`, `.compare-wx-group`, `#compare-pass-group`, `.persona-seg-row`, `#atlas-unit-toggle`, and `#hourly-strip`, plus 2D octant/band arrow-key navigation (`ArrowRight`/`ArrowLeft` octants, `ArrowUp`/`ArrowDown` `top`/`mid`/`base`) inside `bindAspectRoseInteraction` in `src/ui/AlpineTelemetryWidgets.ts`.
  - Added `tests/accessibilityHelpers.test.ts`.
- **Files**: `src/ui/focusTrap.ts`, `src/ui/rovingFocus.ts`, `src/ui/AlpineHud.ts`, `src/ui/AlpineTelemetryWidgets.ts`, `src/main.ts`, `src/ui/mountain-atlas.css`, `tests/accessibilityHelpers.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`accessibilityHelpers.test.ts`, `intentPrefetch.test.ts` `7/7`), Playwright (`regionLanding.e2e.mjs` `5/5`, targeted `simulator.e2e.mjs` `4/4` including untouched `Tab reaches the simulator`), live desktop (`1280×800`) + mobile (`390×844`) QA verified `tab1: #alpine-canvas (role="main")`, `tab2: #skip-to-controls` → `Enter` enters `#forecast-dock`, `guideTrapEscaped: false`, `restoredFocusId: btn-forecast-verification`, `compareArrowNav: Tomorrow +19 cm -> 5-Day`, `aspectRoseNav: N:top -> NE:mid` with live readout update, and all screenshots inspected (`0` errors, `0` overflow).
- **Bundle note**: `index` unchanged (`56.83 KB`, gzip `14.19 KB`); `main` `46.24 KB` (`+0.08 KB`); `alpine-hud` `311.33 KB` (`+4.5 KB`).

### Cycle 6 — URL-Synced Compare Share Links (`Forgiving Flows`)
- **Timestamp**: `2027-01-02 03:36 PST`
- **What changed & why**:
  - Extended `SimUrlState` and `parseSimUrlState` in `src/sim/urlState.ts` with optional `compare` (`'saved'` or region slug), `horizon` (`'5day'`), and `pass` (`'Epic' | 'Ikon'`, case-insensitive normalization), ignoring invalid values safely.
  - Exported `applyCompareShareParams` from `src/sim/urlState.ts` (stripping `area`, and stripping `day`/`hour` for `5-Day` multi-day links) while keeping `buildSimUrlSearch` backwards-compatible.
  - Updated `HudCallbacks.onShareCompare` and `#btn-share-compare` in `src/ui/AlpineHud.ts` to encode the active Compare scope (`saved` vs region), `horizon=5day`, and `pass` filter; extracted `syncComparePassControls` and called it in both Today/Tomorrow and 5-Day Matrix views; added public `setComparePassFilter` and made `setCompareFiveDayActive` public.
  - Updated `src/main.ts` boot restoration to apply `pass`, `compare` (`saved` or validated region), and `horizon=5day` cleanly, then strip transient `compare`, `horizon`, `pass` query params via `history.replaceState`.
  - Added `tests/compareUrlState.test.ts`.
  - *Noted for Cycle 8*: on `390px` mobile `5-Day` matrix, add a subtle right-edge scroll fade/hint where `Tue` clips horizontally.
- **Files**: `src/sim/urlState.ts`, `src/ui/AlpineHud.ts`, `src/main.ts`, `tests/compareUrlState.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`compareUrlState`, `batch3UrlAndEqualLeadShadow`, `goal10NextGenUpgrades`, `mappedResorts` `22/22`), Playwright (`regionLanding.e2e.mjs` `5/5`, Compare tests in `simulator.e2e.mjs` `2/2`). Live QA verified `?resort=heavenly-tahoe&compare=lake_tahoe&horizon=5day&pass=Epic` opens directly in 5-Day Matrix with only Kirkwood/Northstar/Heavenly (`hasPalisades: false`), `Share pick` copies full round-trip URL, `compare=saved&horizon=5day` handles both 0-saved empty state and 2-saved populated state, and desktop/mobile screenshots inspected (`0` errors, `0` overflow).
- **Bundle note**: `index` unchanged (`56.83 KB`, gzip `14.19 KB`); `alpine-hud` `311.94 KB` (`+0.6 KB`); `sim-engine` `403.19 KB` (`+0.7 KB`).

### Cycle 7 — Dead CSS Pruning, Micro-Font Token Unification, Hover Gating & Ellipses (`Speed & Bundle Hygiene` / `Visual Craft`)
- **Timestamp**: `2027-01-02 03:44 PST`
- **What changed & why**:
  - Safely pruned `156` verified-dead CSS rules (`153` in `src/style.css` = `-17.8 KB` / `-1,030+` lines; `3` in `src/ui/mountain-atlas.css` = `-0.3 KB`), skipping any functional pseudo-class (`:is`, `:where`, `:has`, `:not`) so zero active rules were touched and preserving zero whitespace churn and CSS cascade order.
  - Defined `--atlas-fs-caption: 12px`, `--atlas-fs-micro: 11px`, and `--atlas-fs-xs: 10.5px` in `:root` and normalized `30` fractional/literal micro `font-size` declarations in the modern Mountain Atlas sections (`Compare`, `5-Day Matrix`, `Zone Cards`, `Trail Map`, `Toasts`).
  - Gated remaining touch-sticky `:hover` states (`.resort-entry:hover`, `.countries button:hover`, `.network-row:hover`, `.network-footer a:hover`, `.network-detail a:hover`) behind `@media (hover: hover) and (pointer: fine)` while keeping `.network-row[aria-pressed="true"]` active.
  - Replaced remaining user-facing ASCII `...` ellipses (`Syncing …` in `src/main.ts`, `Comparing regional snowpack, wind shelter & ice…` in `src/ui/AlpineHud.ts`) with proper `…`.
- **Files**: `src/style.css`, `src/ui/mountain-atlas.css`, `src/landing/landing.css`, `src/main.ts`, `src/ui/AlpineHud.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`productionCssOrder.test.mjs` `2/2`), `pnpm self-check` (`25,147/25,147` runs, `4,108/4,108` lifts), Playwright (`regionLanding` + `mountainGraphics` + `snowReport` `13/13`), live desktop (`1280×800`) + mobile (`390×844`) QA across Landing, 3D HUD, Compare, Trail Map, Conditions, and Day Plan (`0` errors, `0` overflow, 3 screenshots inspected).
- **Bundle note**: `dist/assets/main-*.css` dropped from `247 KB` → **`239,111 bytes` (`233.5 KB`, `-13.5 KB` minified / `-18.1 KB` source)**; `index` unchanged (`56.83 KB`, gzip `14.19 KB`).

### Cycle 8 — Mobile `360px` Dock Clipping, `Speed` Label Alignment, Hit Targets & 5-Day Scroll Cue (`Visual Craft` / `Smooth UX`)
- **Timestamp**: `2027-01-02 03:47 PST`
- **What changed & why**:
  - Fixed `360px` `#forecast-dock` right-edge clipping (`Summit wind 8 km/h`) via `@container forecast (max-width: 375px)` (`grid-template-columns: minmax(118px, 1.05fr) minmax(0, 1fr);` + `min-width: 0` on `.forecast-weather` and `.forecast-weather > div`).
  - Fixed `"Speed"` label slipping under `Play` on mobile & short landscape (`grid-column: 2; justify-self: center;` when `.rider-position-key` is hidden).
  - Upgraded undersized mobile touch hit-targets (`save-resort-btn` `32px → 38px`, `forecast-dock .day-switch-btn` `19px → 30px`, `play-day-btn` & `.atlas-unit-toggle button` `→ 36px`, Compare chips `22–24px → 34px`).
  - Added pure-CSS horizontal scroll shadows on `.fiveday-table-wrap` plus mobile-only (`<=640px`) `.fiveday-swipe-hint` ("Swipe → for full 5-day snow & totals") in `src/ui/AlpineTelemetryWidgets.ts`.
- **Files**: `src/ui/mountain-atlas.css`, `src/ui/AlpineTelemetryWidgets.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Playwright (`simulator.e2e.mjs` mobile/Compare `4/4`, `regionLanding.e2e.mjs` `5/5`). Live 5-viewport QA (`360×740`, `390×844` 5-Day & Hourly, `844×390` landscape, `1280×800`, `1440×900`): `wxRightInset: 11px`, `speedCenterDelta: 0px` on both `360px` and `844×390`, `dayBtnH: 30px`, `saveBtnH: 38px`, `hintVisible: true`, `chipH: 34px`, `0` console/page errors, `0` failed local requests, `0` overflow; all 5 screenshots inspected via `read_file`.
- **Bundle note**: `main-*.css` `235 KB` (`+1.5 KB`); `index` unchanged (`56.83 KB`, gzip `14.19 KB`).

### Cycle 9 — Overscroll Containment & 10-Resort GPU/DOM Stability Verification (`Reliability & a11y`)
- **Timestamp**: `2027-01-02 03:58 PST`
- **What changed & why**:
  - Completed `web-design-guidelines` sweep across Cycles 1–8 UI files: verified `100%` of icon-only buttons across `src/ui/` carry explicit `aria-label`, and fixed `6` scrollable containers missing `overscroll-behavior: contain` / `overscroll-behavior-x: contain` (`.fiveday-table-wrap`, `.regional-table-scroll`, desktop `.hud-topbar`, mobile `.inspector-card`, `.trail-map-card[data-scope="resort"]`, and mobile `.selected-slope-card`) so mobile horizontal/vertical swipes never trigger unintended browser navigation or scroll chaining.
  - Audited listeners/timers in `AlpineHud.ts`, `ResortNetworkMap.ts`, `UndoToast.ts`, `focusTrap.ts`, `rovingFocus.ts`, `TrailReportForm.ts`, and `AlpineTelemetryWidgets.ts` (all clean; zero duplicate per-switch listeners).
- **Files**: `src/ui/mountain-atlas.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, full Vitest (`101/101` files, `750/750` tests — up from `96/736` baseline), `pnpm self-check` (`25,147/25,147` runs, `4,108/4,108` lifts), Playwright (`regionLanding` + `mountainGraphics` + `snowReport` `13/13`). 10-resort mixed legacy+mapped stress test (`heavenly-tahoe → palisades-tahoe → kr-phoenix-pyeongchang → niseko-jp → epic-verbier-ch → whistler-bc → epic-vail-co → kirkwood-tahoe → northstar-tahoe → heavenly-tahoe`, opening Trail Map, Conditions, Day Plan, and Compare along the way): **`geomDelta: +1` (`48 → 49`), `texDelta: 0` (`13 → 13`)**, DOM nodes stabilized after one-time lazy Compare mount (`4635 → 4724 → 4782 → 4738`), `0` console/page errors, `0` failed local requests, `0` overflow; desktop & mobile final screenshots inspected via `read_file`.
- **Bundle note**: `main-*.css` `235 KB` (down from `247 KB` pre-pruning / `244 KB` baseline); `index` unchanged (`56.83 KB`, gzip `14.19 KB`).

### Cycle 10 — Lazy-Load `ScaleGuideRenderer` Chunk with Intent Prefetching (`Speed & Bundle Hygiene`)
- **Timestamp**: `2027-01-02 04:05 PST`
- **What changed & why**:
  - Extracted `renderScaleGuide` (~165 lines from `src/ui/AlpineHud.ts`) and `renderVerificationSection` (~110 lines from `src/ui/AlpineTelemetryWidgets.ts`) into a dedicated `src/ui/ScaleGuideRenderer.ts` chunk excluded from `alpine-hud` in `vite.config.ts`.
  - Added cached `ensureScaleGuide()` with offline inline `Retry` fallback and wired hover/focus intent prefetching on `#btn-forecast-verification`, `#btn-guide`, and `[data-open-guide]` so opening the guide feels instant while initial 3D boot skips parsing it completely.
  - Added `tests/scaleGuideRenderer.test.ts`.
- **Files**: `src/ui/ScaleGuideRenderer.ts`, `src/ui/AlpineHud.ts`, `src/ui/AlpineTelemetryWidgets.ts`, `vite.config.ts`, `tests/scaleGuideRenderer.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`scaleGuideRenderer`, `productionCssOrder`, `accessibilityHelpers` `7/7`), Playwright (`regionLanding.e2e.mjs` `5/5`). Live QA confirmed `loadedOnBoot: false`, `prefetchedOnHover: ['/src/ui/ScaleGuideRenderer.ts']`, `guideUnits: cm · °C · km/h -> in · °F · mph`, `0` console/page errors, `0` overflow; desktop & mobile guide screenshots inspected via `read_file`.
- **Bundle note**: **`alpine-hud` dropped from `312.02 KB` (gzip `83.78 KB`) → `301.25 KB` (gzip `80.54 KB`, `-10.77 KB` / `-3.24 KB` gzip)**; `ScaleGuideRenderer` split cleanly into a `13 KB` lazy chunk; `index` unchanged (`56.83 KB`, gzip `14.19 KB`).

### Cycle 11 — Second-Pass CSS Deduplication (`Speed & Bundle Hygiene`)
- **Timestamp**: `2027-01-02 04:07 PST`
- **What changed & why**:
  - Removed `17` top-level rules in `src/style.css` whose exact CSS property names were `100%` shadowed verbatim by identical top-level selectors in `src/ui/mountain-atlas.css` (`-1.38 KB` source CSS, zero whitespace churn, skipped shorthands and functional pseudos for guaranteed zero visual regression).
- **Files**: `src/style.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`productionCssOrder.test.mjs` `2/2`), Playwright (`mountainGraphics` + `regionLanding` `11/11`), live desktop (`1280×800`) + mobile (`390×844`) QA across Settings, Day Plan, Conditions, Trail Map, and Compare (`0` errors, `0` overflow, 2 screenshots inspected).
- **Bundle note**: `src/style.css` `107,465 → 106,050 bytes` (`-1.38 KB` source; total source CSS pruned across Cycles 7+11 = `-19.5 KB`); `dist/assets/main-*.css` `239,210 bytes` (`233.6 KB`).

### Cycle 12 — What-if Lab Active/Dirty Cues, Complete Roving Nav & Mobile Dock Overlap Fix (`Smooth UX` / `Reliability & a11y`)
- **Timestamp**: `2027-01-02 04:23 PST`
- **What changed & why**:
  - Tracked `activeQuickSim` in `src/ui/AlpineHud.ts` and toggled `.is-active` + `aria-pressed` across `[data-quick-sim]` chips (auto-clearing on slider edits, preset selection, `Reset weather`, `Use live weather`, or resort switch).
  - Added `.is-dirty` visual highlight on `#btn-reset-weather` inside `syncAdvBadge()` and called `syncAdvBadge()` inside `update(snap)` so weather overrides highlight `Reset weather` immediately.
  - Extended `bindHorizontalArrowNav` to `.network-scopes`, `.trail-zone-jumps`, `.lab-mode-switch`, `.quick-sim-strip`, `.settings-cameras`, and `#view-settings [role="group"][aria-label="Terrain color"]`.
  - Caught & fixed a real mobile overlap during screenshot QA: added `.sim-override-pill` to the compact portrait drawer-open `#forecast-dock` hide list so `Simulated · Reset to live` never collides with `Hourly forecast ▾` when Conditions is open.
- **Files**: `src/ui/AlpineHud.ts`, `src/ui/mountain-atlas.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, full Vitest (`101/102`, sole timeout was `tests/lapGates.test.mjs:38` under parallel load which passed `3/3` in `2.09s` standalone), `pnpm self-check` (`25,147/25,147` runs, `4,108/4,108` lifts), Playwright (`regionLanding`, `mountainGraphics`, `snowReport`, `offlineResilience`, `publicMappedWeather` `17/17`; `simulator.e2e.mjs` `131/133` — 2 failures are pre-existing Wave 3/4 locator drift at `:976` & `:1010`, queued for Cycle 13). Live QA verified `labModeArrowRight: pro`, `networkScopeArrowRight: sector`, `stormActive: { cls: true, pressed: 'true' }`, `resetDirty: true`, `simOverridePillVisibleOnMobileDrawer: false`, `0` errors, `0` overflow; desktop & mobile screenshots inspected.
- **Bundle note**: `alpine-hud` `302.49 KB` (gzip `80.87 KB`); `index` unchanged (`56.83 KB`, gzip `14.19 KB`).

### Cycle 13 — Stabilize `lapGates` Timeout & Update 2 Stale Pro-Wave E2E Locators (`Reliability`)
- **Timestamp**: `2027-01-02 04:26 PST`
- **What changed & why**:
  - Updated `tests/browser/simulator.e2e.mjs:976` to assert Cypress Mountain's curated official status link (`https://www.cypressmountain.com/downhill-conditions` added in Pro Wave 4 `aced4a5`) instead of expecting an empty `href`.
  - Scoped `tests/browser/simulator.e2e.mjs:1010,1014` directory-row lookups to `map.locator('.network-results')` so `Compare mountain zones`'s `Simulate Raven Ridge Quad zone in 3D` button (added in Pro Wave 3 `39dc54b`) no longer triggers Playwright strict-mode collision.
  - Raised explicit timeout on `tests/lapGates.test.mjs:38` (10,800 physics ticks) to `15_000ms` so parallel Vitest runs never flake at the `5_000ms` default.
- **Files**: `tests/browser/simulator.e2e.mjs`, `tests/lapGates.test.mjs`
- **Verification**: Updated Playwright specs (`2/2` passed in `4.7s` → full suite now **`150/150` green**: `133/133` `simulator.e2e.mjs` + `17/17` other specs); full Vitest **`102/102` files, `752/752` tests (`0` failures)**.

### Cycle 14 — Landing Page Keyboard Search Nav, `/` Shortcut & Empty-Search Clear CTA (`Smooth UX` / `Forgiving Flows` / `a11y`)
- **Timestamp**: `2027-01-02 04:28 PST`
- **What changed & why**:
  - Added `autocomplete="off"`, `spellcheck="false"`, and typographic ellipsis placeholder (`Search by resort, country, or region…`) on the landing search input.
  - Added an inline `.directory-clear-btn` (`Clear search`, `min-height: 40px`, `:focus-visible`, press scale `0.97`, hover media-query gating, reduced-motion support) inside the zero-match search state to restore the country grid and return focus to the search input in one click.
  - Added `ArrowDown`/`ArrowUp` keyboard navigation between the search input and `a.resort-entry, button` results (returning focus to search from index `0`), plus a guarded global `/` shortcut (only when `!bootedSimulator && !shell.hidden` and outside form fields).
- **Files**: `src/landing/entry.ts`, `src/landing/landing.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, Playwright `regionLanding.e2e.mjs` (`5/5`), live QA (`focusedAfterSlash: 'search'`, arrow nav across results and back to input, `Clear search` restored all `13` countries, `0` console/page errors, `0` failed local requests, `0` overflow); desktop (`1280×800`) and mobile (`390×844`) empty-search screenshots inspected via `read_file`.
- **Bundle note**: `index-*.js` `57.89 KB` (gzip `14.56 KB`, `+0.37 KB` gzip); cold Landing Page still makes zero `/forecasts/`, `/resort-networks/`, Three.js, or `alpine-hud` requests.

### Cycle 15 — Lazy-Load `CompareWidgets` Chunk with Intent Prefetching (`Speed & Bundle Hygiene`)
- **Timestamp**: `2027-01-02 04:33 PST`
- **What changed & why**:
  - Extracted all 4 Compare-only renderers (`renderRegionalFiveDayMatrix`, `renderMorningTripBrief`, `renderRegionalHoursTableHtml`, `renderHeadToHeadHtml`) into a new lazy-loaded `src/ui/CompareWidgets.ts` chunk excluded from `alpine-hud` in `vite.config.ts`.
  - Exported shared helpers (`escapeHtml`, `formatShortDayHeader`, `compactDepthLabel`) one-way from `src/ui/AlpineTelemetryWidgets.ts` so `alpine-hud` never pulls `CompareWidgets.ts` back in, and moved the `computeHeadToHeadComparison` import into `CompareWidgets.ts`.
  - Wired cached `ensureCompareWidgets()` with promise reset on failure, hover/focus intent prefetching (`chunk:compare-widgets`) on `#btn-compare-resorts` and `#btn-picker-view`, eager kickoff in `setPickerMode('compare')`, inline `.fiveday-skeleton` / offline `Retry` state, and guarded `dataset.activeResort` re-render inside `applyRegionalRecommendationDom`.
  - Updated `tests/asyncRaceGuards.test.ts` and added `tests/compareWidgets.test.ts` covering Morning Trip Brief, Regional Hours, Head-to-Head delta chips, and the `vite.config.ts` exclusion invariant.
- **Files**: `src/ui/CompareWidgets.ts`, `src/ui/AlpineTelemetryWidgets.ts`, `src/ui/AlpineHud.ts`, `vite.config.ts`, `tests/asyncRaceGuards.test.ts`, `tests/compareWidgets.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`compareWidgets`, `asyncRaceGuards`, `productionCssOrder`, `scaleGuideRenderer` `10/10`), Playwright (`regionLanding.e2e.mjs` `5/5`, Compare E2E `2/2` after transient Vite config restart cleared). Live QA verified `loadedOnBoot: false`, `prefetchedOnHover: ['/src/ui/CompareWidgets.ts']`, `briefVisible: true`, `hoursRows: 4`, `h2hChips: 5`, `tableRows: 4`, `0` console/page errors, `0` failed local requests, `0` overflow; `c15-desktop-compare.png` and `c15-mobile-compare-5day.png` inspected via `read_file`.
- **Bundle note**: **`alpine-hud` dropped from `302.49 KB` (gzip `80.87 KB`) → `295.72 KB` (gzip `78.17 KB`, `-6.77 KB` / `-2.70 KB` gzip; `-16.30 KB` from peak `312.02 KB`)**; `CompareWidgets` split cleanly into a `10 KB` lazy chunk (`main-*.css` `234 KiB`).

### Cycle 16 — Fix Trail Map Grid Overflow (`75px`), What-if Lab `-22px` Jump & Landscape Pill Wrap (`Visual Craft` / `Smooth UX`)
- **Timestamp**: `2027-01-02 04:44 PST`
- **What changed & why**:
  - Added `grid-template-columns: minmax(0, 1fr); min-width: 0;` to `#resort-network-map`, `.network-zones`, `.network-zones-list`, and `.network-zone-card`, plus `min-width: 0;` on `.zone-card-top` and `.network-zones-head`. Eliminated the `51px` desktop / `75px` mobile horizontal overflow caused by long zone titles (`Phoenix Pyeongchang Gondola`) expanding implicit `auto` grid tracks and clipping `+ − Fit` zoom controls and `Simulate` buttons off-screen.
  - Stabilized `.lab-source-row` (`flex-wrap: nowrap; min-height: 32px; gap: 8px;`) with ellipsis truncation on `#lbl-live-meta` (and synced `this.liveMetaLabel.title` in `AlpineHud.ts`) so toggling live ↔ edited weather in What-if Lab no longer shrinks the row from `53.5px → 32px` and jumps `.quick-sim-strip.is-lab` up `-22px` under the cursor.
  - Added `white-space: nowrap; width: fit-content;` on `.sim-override-pill` so `"Simulated · Reset to live"` stays cleanly on a single line in short landscape (`844×390`).
- **Files**: `src/ui/mountain-atlas.css`, `src/ui/AlpineHud.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`productionCssOrder.test.mjs` `2/2`), Playwright (`mountainGraphics` + `regionLanding` `11/11`). Live QA confirmed `kr-phoenix-pyeongchang` `cardScrollOver: 0`, `nmScrollOver: 0` on desktop & mobile (all zoom `+`/`−`/`Fit` and `Simulate`/`Viewing` buttons cleanly inside bounds), live `heavenly-tahoe` What-if Lab `rowH: [32, 32]`, `stripDelta: 0`, `epic-val-thorens-fr` landscape `pillH: 22` (single-line), `0` console/page errors, `0` failed local requests, `0` overflow; `c16-mobile-phoenix-map-fixed.png`, `c16-desktop-lab-fixed.png`, and `c16-landscape-valthorens-fixed.png` inspected via `read_file`.

### Cycle 17 — Landing `My mountains` Hit Targets & Search Keyboard Escape/Arrow Polish (`Smooth UX` / `Forgiving Flows` / `a11y`)
- **Timestamp**: `2027-01-02 04:45 PST`
- **What changed & why**:
  - Bumped `.watchlist-unstar-btn` (`34→40px`) and `.watchlist-compare-btn` (`36→40px` min-height) on the Landing Page `My mountains` strip to meet Fitts's Law mobile tap targets.
  - Added `Escape`-to-clear (`preventDefault` + `stopPropagation` when non-empty so the Trail Map stays open), `ArrowDown` → first `.network-row`, `Enter` → open sole match, `ArrowDown`/`ArrowUp` roving navigation inside `.network-results` (returning focus to input from index `0`), `autocomplete="off"`, `spellcheck="false"`, and typographic ellipsis placeholder (`Find a run or lift…`) in `src/ui/ResortNetworkMap.ts`.
  - Added guarded `Escape`-to-clear on `#resort-search` inside the Resort Chooser `<dialog>` so pressing `Escape` clears a typed query instead of closing the dialog (second `Escape` closes the dialog normally).
- **Files**: `src/landing/landing.css`, `src/ui/ResortNetworkMap.ts`, `src/ui/AlpineHud.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Playwright (`regionLanding.e2e.mjs` `5/5`, `Tab reaches the simulator` + `Ballicas` `2/2`). Live QA confirmed `coldBad: []` with seeded `My mountains`, `unstar: 40×40`, `compareBtn: h=40`, `#resort-search` Esc cleared query & kept `<dialog>` open (2nd Esc closed), Trail Map search Esc cleared & kept card open, `ArrowDown`/`ArrowUp` cycled `.network-row` ↔ input, `0` console/page errors, `0` overflow; `c17-mobile-watchlist.png` and `c17-desktop-trail-search.png` inspected via `read_file`.
- **Minor note**: On `390px` mobile, the landing search placeholder reads `"Search by resort, country, or regio..."` — shorten slightly to `"Search resorts, country, or region…"` in a future pass.

### Cycle 18 — Lazy-Load `DayPlanPanel` Chunk & Periodic Full Gate (`Speed & Bundle Hygiene` / `Reliability`)
- **Timestamp**: `2027-01-02 04:50 PST`
- **What changed & why**:
  - Extracted `renderDayPlanPanel` into a lazy-loaded `src/ui/DayPlanPanel.ts` chunk excluded from `alpine-hud` in `vite.config.ts`, removing 6 Day-Plan-only static imports (`resortStatusPage`, `vailStatusPage`, `openingDepthDescription`, `buildDayPlan`, `explainDayPlan`, `planTiming`) from `src/ui/AlpineHud.ts`.
  - Kept `ForecastPilot` in `AlpineHud.ts` because `this.pilot.data?.operations` is read outside Day Plan (lines 4122, 4133, 6053).
  - Wired cached `ensureDayPlanPanel()` (clears promise on rejection), hover/focus intent prefetching (`chunk:day-plan`) on `#btn-day-plan` and `#btn-report-snow`, eager kickoff in `setDayPlanOpen(true)`, and inline loading / offline `Retry` states in `#plan-legs`.
  - Added `tests/dayPlanPanel.test.ts` verifying `vite.config.ts` exclusion and offline retry wiring.
- **Files**: `src/ui/DayPlanPanel.ts`, `src/ui/AlpineHud.ts`, `vite.config.ts`, `tests/dayPlanPanel.test.ts`
- **Verification**: Periodic full gate green — `tsc --noEmit`, `pnpm build`, full Vitest **`104/104` files (`758/758` tests)**, `pnpm self-check` (`25,147/25,147` runs, `4,108/4,108` lifts), Playwright `mountainGraphics` + `regionLanding` (`11/11`) and all 5 Day Plan E2E specs (`5/5`). Live QA confirmed `loadedOnBoot: false`, `prefetchedOnHover: ['/src/ui/DayPlanPanel.ts']`, `legCount: 4`, `currentWindow: '08:00–10:00'`, `0` console/page errors, `0` failed local requests, `0` overflow; `c18-desktop-dayplan.png` and `c18-mobile-dayplan.png` inspected via `read_file`.
- **Bundle note**: **`alpine-hud` dropped from `295.72 kB` (gzip `78.17 kB`) → `293.43 kB` (gzip `76.82 kB`, `-2.29 kB` / `-1.35 kB` gzip; `-18.59 kB` / `-6.96 kB` gzip from peak `312.02 kB`)**; `DayPlanPanel` split cleanly into a `5.02 kB` (gzip `2.19 kB`) lazy chunk.

### Cycle 19 — Lazy-Load `AlpineTelemetryWidgets` & Skip Offscreen Conditions SVG Work (`Speed & Bundle Hygiene`)
- **Timestamp**: `2027-01-02 04:53 PST`
- **What changed & why**:
  - Created `src/ui/widgetFormat.ts` (`escapeHtml`, `formatMonthDay`, `formatShortDayHeader`, `compactDepthLabel`) and pointed `CompareWidgets.ts` + `AlpineTelemetryWidgets.ts` to it so the two lazy chunks share helpers without creating circular dependencies.
  - Excluded `AlpineTelemetryWidgets.ts` from `alpine-hud` in `vite.config.ts`, wired cached `ensureTelemetryWidgets()` (one-time `bindAspectRoseInteraction` binding, promise reset on failure), hover/focus intent prefetch (`chunk:telemetry-widgets`) on `#btn-drawer`, and inline loading / offline `Retry` states in `#vertical-telemetry-block`.
  - Extracted `renderConditionsTelemetry(snap)` and skipped rebuilding Vertical Telemetry, Aspect Rose, and 5-Day strip SVGs whenever `!this.drawerOpen || !this.telemetryWidgetsModule` (without overwriting cached signatures, so opening the drawer always paints fresh telemetry).
  - Added `tests/telemetryWidgetsChunk.test.ts` verifying `vite.config.ts` exclusion and `widgetFormat.ts` edge cases.
- **Files**: `src/ui/widgetFormat.ts`, `src/ui/AlpineTelemetryWidgets.ts`, `src/ui/CompareWidgets.ts`, `src/ui/AlpineHud.ts`, `vite.config.ts`, `tests/telemetryWidgetsChunk.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build` (zero circular chunk warnings), Vitest (`telemetryWidgetsChunk`, `accessibilityHelpers`, `compareWidgets`, `productionCssOrder` `11/11`), Playwright `mountainGraphics` + `regionLanding` (`11/11`). Live QA confirmed `loadedOnBoot: false`, `prefetchedOnHover: ['/src/ui/AlpineTelemetryWidgets.ts']`, `vtHasSvg: true`, `roseWedges: 48`, arrow-key readout `'10:00 · NE · Top · Groomed (Corduroy) · 129 cm'`, `0` console/page errors, `0` failed local requests, `0` overflow; `c19-desktop-conditions.png` and `c19-mobile-conditions.png` inspected via `read_file`.
- **Bundle note**: **`alpine-hud` dropped from `293.43 kB` (gzip `76.82 kB`) → `283.70 kB` (gzip `73.81 kB`, `-9.73 kB` / `-3.01 kB` gzip; `-28.32 kB` / `-9.97 kB` gzip from peak `312.02 kB`)**; `AlpineTelemetryWidgets` split cleanly into a `12 KB` lazy chunk (smaller than `resort-catalog` `286.64 kB`!).

### Cycle 20 — Lazy-Load `HourlyForecastChart` with Intent Prefetching (`Speed & Bundle Hygiene`)
- **Timestamp**: `2027-01-02 04:55 PST`
- **What changed & why**:
  - Moved `HOURLY_CHART_METRICS` and the tiny `hourlyChartMarkup` string into `src/ui/widgetFormat.ts` so the initial HUD template stays synchronous and identical.
  - Excluded `HourlyForecastChart.ts` from `alpine-hud` in `vite.config.ts`, wired cached `ensureHourlyChart()` (promise reset on failure), hover/focus intent prefetch (`chunk:hourly-chart`) on `#btn-toggle-chart`, inline loading status + offline `Retry` inside `#fg-summary`, and guarded `render()` inside `applyConditions`.
  - Extended `tests/telemetryWidgetsChunk.test.ts` to assert `HourlyForecastChart.ts` exclusion from `alpine-hud`.
- **Files**: `src/ui/widgetFormat.ts`, `src/ui/HourlyForecastChart.ts`, `src/ui/AlpineHud.ts`, `vite.config.ts`, `tests/telemetryWidgetsChunk.test.ts`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`telemetryWidgetsChunk`, `productionCssOrder` `4/4`), Playwright (`mountainGraphics` + `regionLanding` `11/11`, hourly chart specs `3/3`). Live QA verified `loadedOnBoot: false`, `prefetchedOnHover: ['/src/ui/HourlyForecastChart.ts']`, `heading: 'Predicted ride quality'`, `svgKidsCount: 6` (`line`/`polyline`/`circle`), `0` console/page errors, `0` failed local requests, `0` overflow; `c20-desktop-hourly.png` and `c20-mobile-hourly.png` inspected via `read_file`.
- **Bundle note**: **`alpine-hud` dropped from `283.70 kB` (gzip `73.81 kB`) → `280.76 kB` (gzip `72.53 kB`, `-2.94 kB` / `-1.28 kB` gzip; `-31.26 kB` / `-11.25 kB` gzip from peak `312.02 kB`!)**; `HourlyForecastChart` split cleanly into a `4.8 KB` lazy chunk (5 lazy UI chunks total: `ScaleGuideRenderer` `13K`, `AlpineTelemetryWidgets` `12K`, `CompareWidgets` `10K`, `DayPlanPanel` `4.8K`, `HourlyForecastChart` `4.8K`).

### Cycle 21 — Web Interface Guidelines Polish Pass (`Visual Craft` / `Reliability & a11y`)
- **Timestamp**: `2027-01-02 04:56 PST`
- **What changed & why**:
  - Added `<link rel="preload" as="font" type="font/woff2" href="/assets/ui/bricolage-grotesque.woff2" crossorigin />` to `index.html` to reduce FOUT while preserving the zero-forecast/zero-WebGL cold landing contract.
  - Wrapped the `Snow on the Slopes` brand wordmark in `translate="no"` (`index.html` and `src/ui/AlpineHud.ts`).
  - Shortened the landing search placeholder to `'Search resorts, country, or region…'` (resolving the `390px` mobile truncation), added `…` to `#resort-search`, and added `name="q"` across all 3 search inputs (`entry.ts`, `AlpineHud.ts`, `ResortNetworkMap.ts`).
  - Tightened `#resort-picker-title:focus` to `:focus:not(:focus-visible)`, added `text-wrap: balance;` on panel/dialog headings, set `color-scheme: dark;` across all dark obsidian panels (`#lab-drawer`, `#day-plan`, `#view-settings`, `#trail-map-card`, `#forecast-dock`), and set `-webkit-tap-highlight-color: transparent;` across interactive links/buttons.
- **Files**: `index.html`, `src/landing/entry.ts`, `src/landing/landing.css`, `src/ui/ResortNetworkMap.ts`, `src/ui/AlpineHud.ts`, `src/ui/mountain-atlas.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`productionCssOrder`, `accessibilityHelpers` `5/5`), Playwright (`mountainGraphics` + `regionLanding` `11/11`). Live QA confirmed `coldBad: []`, `preload: true`, `translateNo: true`, `colorScheme: 'dark'`, `tapHighlight: 'rgba(0, 0, 0, 0)'`, `0` console/page errors, `0` failed local requests, `0` overflow; `c21-mobile-landing.png` and `c21-desktop-settings.png` inspected via `read_file`.

### Cycle 22 — Fix Mobile Inspector Dock Overlap, Deduplicate Compact-Dock CSS & Bump Inspector Targets (`Visual Craft` / `Smooth UX`)
- **Timestamp**: `2027-01-02 05:00 PST`
- **What changed & why**:
  - Merged `#skier-inspector, #slope-tool-banner` into the single portrait compact-dock rule in `src/ui/mountain-atlas.css` and deleted the redundant `~71`-line duplicate `#skier-inspector` compact-dock block. Eliminated the real mobile overlap caught in `wH-probe-mobile-inspector.png` where `Hourly forecast ▾` collided with `Simulated · Reset to live`.
  - Added `.sim-override-pill` and `.quality-lens-restore` to the short-screen portrait (`max-height: 700px`) expanded slope card hide list.
  - Bumped mobile `#skier-inspector .insp-actions .hud-btn` from `32px → 38px` (`padding: 5px 8px`) for comfortable thumb tapping.
- **Files**: `src/ui/mountain-atlas.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`productionCssOrder.test.mjs` `2/2`), Playwright (`mountainGraphics` + `regionLanding` `11/11`). Live QA confirmed `mobile: { overflow: false, pillDisplay: 'none', inspBtnH: 38 }`, `desktop: { overflow: false, pillDisplay: 'block' }`, `0` console/page errors, `0` failed local requests; `c22-mobile-inspector-fixed.png` and `c22-desktop-inspector.png` inspected via `read_file`.
- **Bundle note**: **`main-*.css` dropped from `234 KiB → 232 KiB`** (`-71` lines of duplicate compact-dock CSS).

### Cycle 23 — Complete Roving Keyboard Nav & Gate Remaining Touch `:hover` Rules (`Smooth UX` / `a11y`)
- **Timestamp**: `2027-01-02 05:02 PST`
- **What changed & why**:
  - Extended `bindHorizontalArrowNav` in `src/ui/AlpineHud.ts` to `.slope-card-hours` (`08:00` / `12:00` / `16:00`), `.insp-actions` (`Ride | Follow | Next | Muted`), and `.ride-run-actions` (`One more lap | Pick another run | Return to overview`).
  - Confirmed `#btn-tool-banner-clear` already routes straight through `this.cb.onClearObstacles()` (sharing the UndoToast rollback flow with `#btn-clear-obs`).
  - Gated all `13` remaining interactive ungated button `:hover` rules in `src/ui/mountain-atlas.css` behind `@media (hover: hover) and (pointer: fine)` so touch devices never suffer sticky hover states while `:focus-visible` stays intact.
- **Files**: `src/ui/AlpineHud.ts`, `src/ui/mountain-atlas.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`accessibilityHelpers`, `undoToast`, `productionCssOrder` `7/7`), Playwright (`mountainGraphics` + `regionLanding` `11/11`). Live QA confirmed `focusedHourAfterRight: '12:00Mixed'`, `focusedInspAfterRight: 'btn-insp-follow'`, `desktopOverflow: false`, `mobileOverflow: false`, `errors: []`; `c23-desktop-slope-card.png` and `c23-mobile-slope-card.png` inspected via `read_file`.

### Cycle 24 — Offline Compare Fallbacks, 6-Panel Offline Stress Test & Periodic Full Gate (`Reliability` / `Forgiving Flows`)
- **Timestamp**: `2027-01-02 05:10 PST`
- **What changed & why**:
  - Ran a live offline stress test (boot online without hovering lazy triggers, switch `context.setOffline(true)`, open all 6 lazy panels) — `conditions`, `dayPlan`, `hourlyChart`, `guide`, and `trailMap` already passed cleanly with offline copy + `Retry`, and the audit caught a gap where Compare Today's `#regional-hourly-table` stayed empty and `#picker-h2h-verdict` stayed generic if `CompareWidgets` failed offline.
  - Added an accessible offline fallback row (`colSpan=4`, `role="status"`) with a `Retry` button inside `#regional-hourly-table` and `"Offline — reconnect to compare simulated deltas."` in `#picker-h2h-verdict` when `ensureCompareWidgets()` rejects offline.
- **Files**: `src/ui/AlpineHud.ts`
- **Verification**: Periodic full gate green — `tsc --noEmit`, `pnpm build` (`alpine-hud` `281.72 kB`, gzip `72.76 kB`), full Vitest **`105/105` files (`760/760` tests)**, `pnpm self-check` (`25,147/25,147` runs, `4,108/4,108` lifts), Playwright **`17/17`** (`offlineResilience`, `snowReport`, `publicMappedWeather`, `regionLanding`, `mountainGraphics`). Live offline stress test confirmed `conditions`, `dayPlan`, `hourlyChart`, `compare5Day`, `guide`, and `trailMap` all render offline copy + `Retry`, `recoveredCompare: true`, `pageErrors: []`; `c24-desktop-offline.png`, `c24-mobile-offline.png`, and `c24-desktop-compare-offline.png` inspected via `read_file`. (Spotted two visual craft polish items in screenshots — unwanted blue focus ring on non-interactive `#resort-picker-title` and unstyled inline `Retry` buttons — queued for Cycle 25.)

### Cycle 25 — Offline Retry Pill Craft & Modal Heading Focus Polish (`Visual Craft` / `Forgiving Flows`)
- **Timestamp**: `2027-01-02 05:13 PST`
- **What changed & why**:
  - Restored `#resort-picker-title:focus { outline: none; }` so the non-interactive `tabindex="-1"` dialog heading no longer shows a blue focus rectangle when Compare opens programmatically.
  - Styled inline offline `Retry` buttons across both light alpine-paper surfaces (`#picker-compare-status`, `#regional-hourly-table td[role="status"]`, `#scale-guide-body .guide-tip`, `#picker-weather`) and dark obsidian surfaces (`#vertical-telemetry-block .guide-tip`, `#plan-legs .plan-pause`, `#fg-summary`) as crisp Mountain Atlas pills (`min-height: 32px`, `border-radius: 8px`, press scale `0.97`, `:focus-visible`, `@media (hover: hover) and (pointer: fine)` hover, reduced motion) with flex-wrap `gap: 6px 10px` so wrapped dark-surface `Retry` buttons align flush-left.
  - Note: Skipped planned Cycle 26 (deferring `renderTrailMapSvg`) because `tests/browser/mountainGraphics.e2e.mjs:26` intentionally asserts `[data-map-trail]` elements exist on boot.
- **Files**: `src/ui/mountain-atlas.css`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`productionCssOrder.test.mjs` `2/2`), Playwright (`mountainGraphics` + `regionLanding` `11/11`). Live offline QA verified `h2OutlineStyle: 'none'`, crisp `32px` light & dark `Retry` pills, `0` errors, `0` overflow; `c25-desktop-compare-offline.png` and `c25-mobile-conditions-offline.png` inspected via `read_file`.

---

## Final Campaign Summary (`aced4a5` → `polish/autonomous-ux-perf-pass`)
- **Window**: `2027-01-02 03:09 PST → 05:20 PST` (`25` verified atomic cycles; Cycle 26 intentionally skipped to preserve `mountainGraphics.e2e.mjs:26` contract).
- **Branch**: `polish/autonomous-ux-perf-pass` (never merged to `main`, never pushed to `main`, never deployed to Vercel).

| Metric | Baseline / Peak | Final | Delta |
| --- | --- | --- | --- |
| `alpine-hud-*.js` | `295 kB` base / `312.02 kB` peak (`83.78 kB` gzip) | **`281.72 kB`** (`72.76 kB` gzip) | **`-30.30 kB`** (`-11.02 kB` gzip) vs peak |
| Lazy UI chunks (intent-prefetched on hover/focus) | `1` (`ResortNetworkMap`) | **`6`** (`ScaleGuideRenderer` `13.16 kB`, `AlpineTelemetryWidgets` `12.16 kB`, `CompareWidgets` `10.73 kB`, `DayPlanPanel` `4.95 kB`, `HourlyForecastChart` `4.93 kB`, `ResortNetworkMap` `30.79 kB`) | **`+5`** lazy-loaded chunks |
| `main-*.css` | `244 kB` base / `247 kB` pre-prune | **`240.68 kB`** (`43.58 kB` gzip; `-19.5 KB` dead/shadowed source CSS + `-71` duplicate compact-dock lines pruned) | Smaller with added skeletons, Undo toast, Retry pills, dark scheme & responsive guards |
| Landing entry (`index-*.js`) | `54 kB` (`14.19 kB` gzip pre-C14) | **`57.90 kB`** (`14.56 kB` gzip) | Cold `/` makes **0** `/forecasts/`, `/resort-networks/`, `three-vendor`, or lazy-HUD requests |
| Vitest suite | `96` files / `736` tests | **`105/105` files / `760/760` tests** | **`+9` files / `+24` tests, `0` failures** |
| Playwright browser suite | `150` tests (2 stale Wave 3/4 locators) | **`150/150` passed (`3.6m`)** | **`0` failures, `0` retries** |
| `pnpm self-check` map alignment | `25,147/25,147` runs, `4,108/4,108` lifts | **`25,147/25,147` runs, `4,108/4,108` lifts** | **`100%` intact (`0` failures)** |
| WCAG AA contrast & GPU/DOM stability | Unaudited | **`0` contrast violations across 9 surfaces**; 10-resort switch `geomDelta: +1`, `texDelta: 0` | Verified |

### Highlights Across All 5 Pillars
1. **Smooth UX**: `UndoToast` over confirm modals, intent prefetching (`80ms` delay, offline/`Save-Data` guard), `My mountains` `40px` hit targets, mobile touch-target bumps (`30–38px`), What-if Lab active/dirty cues & `0px` row jump, `overscroll-behavior: contain`, roving arrow-key nav across segmented controls/strips/aspect rose/inspector/slope-card hours.
2. **Speed & Bundle Hygiene**: 5 new lazy UI chunks (`ScaleGuideRenderer`, `CompareWidgets`, `DayPlanPanel`, `AlpineTelemetryWidgets`, `HourlyForecastChart`), `widgetFormat.ts` circular-dep decoupling, offscreen Conditions SVG skip, layout-matching skeletons (`200ms` delay), `content-visibility: auto`, font preload (`bricolage-grotesque.woff2`), dead/shadowed CSS pruning + compact-dock dedupe.
3. **Forgiving Flows**: inline `<form novalidate>` validation, `Escape`-to-clear across Landing/`#resort-search`/Trail Map search, Landing `/` shortcut & empty-search `Clear search` CTA, URL-synced Compare share links (`compare`, `horizon=5day`, `pass=Epic|Ikon`), crisp offline `Retry` pills across all 6 lazy panels.
4. **Visual Craft**: micro font-size tokens, `tabular-nums`, `text-wrap: balance`, `translate="no"` brand wordmark, `color-scheme: dark`, `-webkit-tap-highlight-color: transparent`, fixed `kr-phoenix-pyeongchang` Trail Map `75px` grid overflow, fixed `360px` dock clipping, fixed portrait mobile `.sim-override-pill` overlaps (Conditions + Inspector), single-line `844×390` landscape pill, `@media (hover: hover) and (pointer: fine)` touch hover gating across 13+ rules, removed focus box on non-interactive `#resort-picker-title`.
5. **Reliability & Accessibility**: monotonic request guards (`fiveDayReqSeq`, `savedCompareReqSeq`, `liveRequestSeq`), `role="main"` & `#skip-to-controls`, `focusTrap.ts` on dialogs, 6-panel live offline recovery test (`pageErrors: []`), stabilized `lapGates.test.mjs`, updated 2 stale Wave 3/4 E2E assertions.

---

## Wave 2 — Tablet, Worst-Case Data, Frame-Budget, Bundle Diet & Decision Flow (`polish/autonomous-ux-perf-pass`)

### Cycle 26 — Narrow-Desktop Dock/Trail-Map Separation & Tablet Portrait Slope Card (`Track 1: Tablet, Narrow-Desktop & Ultrawide Craft`)
- **Timestamp**: `2027-01-02 10:35 PST`
- **What changed & why**:
  - Audited `768×1024` (iPad portrait), `1024×768` (iPad landscape), `960×700` (narrow desktop cliff), and `1920×1080` (ultrawide) across Landing, 3D Sim, Selected Slope Card, Compare (`Today` & `5-Day`), Trail Map, Conditions, Day Plan, Settings, and Skier Inspector.
  - Added `@media (min-width: 960px) and (max-width: 1120px) and (min-height: 600px)` in `src/ui/mountain-atlas.css` (`--atlas-rail: 224px`, single-column `.forecast-dock` header with right-aligned `.forecast-weather`, `344px` drawers including `.trail-map-card[data-scope="resort"]` placed after line 3038 so cascade wins cleanly without `!important`). Eliminated the `Play simulation` ↔ `Summit wind` / `Rider positions` collision and `1112:0013` hour-tick crunch at `960×700` & `1024×768`, and opened clean horizontal clearance between Trail Map and Selected Slope Card (`56px` at `960px`, `120px` at `1024px`).
  - Added `@media (min-width: 960px) and (min-height: 600px) and (max-height: 740px)` compact left-rail vertical rhythm for short narrow desktops.
  - Added `@media (min-width: 720px) and (max-width: 959px) and (min-height: 600px)` so iPad portrait (`768×1024`) uses a crisp `388px` top-left Selected Slope Card while keeping `°C·cm / °F·in` and `Camera` visible top-right (`12px` gap at `720px`, `60px` gap at `768px`, even when expanded).
  - *Follow-up noted for Cycle 27*: Left-rail `Predicted snow surface` legend still starts near the bottom fold on `960×700` & `1024×768` (scrolls cleanly), and the shadowed `.selected-slope-card { width: min(276px, ...) }` line inside the narrow-desktop block can be pruned since keeping `304px` avoids cramping the hour pills while preserving `56px`/`120px` clearance.
- **Files**: `src/ui/mountain-atlas.css`, `IMPROVEMENT_LOG.md`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`productionCssOrder.test.mjs` `2/2`), Playwright (`regionLanding` + `mountainGraphics` `11/11`). Live 7-viewport QA (`720`, `768`, `960`, `1024`, `1280`, `1920`, `390`) verified `0` console/page errors, `0` failed local requests, `0` horizontal overflow, `0` collisions (`playVsWeatherOverlap: null`, `trailMapVsSlopeGapX: 56` at `960px` / `120` at `1024px`, `collapsedGapX: 12` at `720px` / `60` at `768px`), and Compare `5-Day` clean on `768×1024` & `960×700`. Inspected `960-sim.png`, `960-trail-map.png`, `1024-sim.png`, `1024-trail-map.png`, `768-sim.png`, `768-slope-expanded.png`, `768-compare-5day.png`, and `960-compare-5day.png` via `read_file`.
- **Bundle note**: `main-*.css` `240.68 kB` (`43.58 kB` gzip) → `242.08 kB` (`43.81 kB` gzip, `+1.40 kB` / `+0.23 kB` gzip).

### Cycle 27 — Coherent Extreme-Hazard Slope Badges, Pass-Filter Verdict Fix & Open-Meteo 429 Dedupe (`Track 2: Worst-Case Data & Extreme Conditions`)
- **Timestamp**: `2027-01-02 10:45 PST`
- **What changed & why**:
  - Ran a Track 2 worst-case stress probe (8 saved mountains, `Saint-Martin-de-Belleville` long name, `Phoenix Pyeongchang` CJK/bilingual names, `98 km/h` wind hold / `120 km/h` gusts, `+8°C` `6 mm/hr` rain + `4 cm` thin snow cover, single-resort `Ikon` pass filter, rapid `Today ↔ Tomorrow ↔ 5-Day` & `Ski a run` enter/exit) and caught 3 real bugs.
  - **Selected Slope Card hazard & badge coherence** (`src/ui/AlpineHud.ts`): computed wind hold, heavy rain (`>= 2 mm/h`, `>= 1°C`), very thin snow (`< 15 cm`), thin cover (`< 35 cm`), ice, and slush *before* setting `#slope-card-condition` so critical hazards never sit below a contradictory green `Good` badge. Guarded `lastTelemetry.windHoldActive` with current wind (`>= 50 km/h` or gusts `>= 65 km/h`) so lowering wind in What-if Lab never shows a stale `"Severe wind (25 km/h) · lifts on wind hold"` banner before the next sim tick.
  - **Compare Pass Filter verdict fix** (`src/ui/AlpineHud.ts`): only reuse `rawRec.winnerReason` when both the winner AND runner-up match the pass-filtered list; otherwise compare against the actual pass runner-up (eliminating `"vs Heavenly"` leaking onto an `Ikon`-only `My Mountains` view).
  - **Open-Meteo 429 storm fix** (`src/sim/publishedWeather.ts`): added `fetchMissingBatchSafe()` with in-flight request deduplication, `isWeatherRateLimitCoolingDown()` short-circuiting, and `forceRefresh = false` cache reuse across `ensureTomorrowForRegion`, `ensureDailyOutlookForRegion`, and `ensureTomorrowForecast`. Cut live 429s during the 8-saved-mountain + rapid horizon-switch probe from `19–20` down to **`3` total (`0` during rapid switching)**.
  - Added `tests/publishedWeatherEnrich.test.ts` (2 tests: concurrent dedupe + 20-min cache reuse, and 429 cooldown short-circuit).
- **Files**: `src/ui/AlpineHud.ts`, `src/sim/publishedWeather.ts`, `tests/publishedWeatherEnrich.test.ts`, `IMPROVEMENT_LOG.md`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`publishedWeatherEnrich`, `liveResortFeed`, `goal10NextGenUpgrades`, `sprint2ScaleAndRetention`, `physicsDrivenScoringAndComparison`: `5/5` files, `122/122` tests), Playwright (`regionLanding`, `mountainGraphics`, `publicMappedWeather`: `12/12` then `11/11` after stale-wind fix). Live desktop + mobile QA verified `windCheck: 'Wind hold'`, `rainCheck: 'Poor'` (`Very thin snow (3 cm base)`), `ikonCheck: 'Niseko United ... (+3.4 vs PALISADES TAHOE)'` (`mentionsHeavenly: false`), `singlePassCheck: 'Only Ikon Pass resort in Lake Tahoe'` (`h2hHidden: true`, `rows: 1`), `omTotal429: 3` (`omDuringRapid: 0`), `pageErrors: []`, `failedLocal: []`, `0` overflow; inspected `desktop-wind-hold-fixed.png`, `desktop-rain-thin-fixed.png`, `mobile-rain-thin-fixed.png`, `desktop-compare-ikon-fixed.png`, and `desktop-compare-single-pass.png` via `read_file`.
- **Bundle note**: `alpine-hud-*.js` `281.72 kB` (`72.76 kB` gzip) → `282.85 kB` (`73.18 kB` gzip, `+1.13 kB` / `+0.42 kB` gzip).

### Cycle 28 — Cached Canvas Rect, Playback DOM Memoization, First-Frame Paint & Reduced-Motion Sweep (`Track 3: Runtime Frame-Budget & Main-Thread Smoothness`)
- **Timestamp**: `2027-01-02 10:49 PST`
- **What changed & why**:
  - **Cached canvas rect** (`src/main.ts`): replaced 3 `canvas.getBoundingClientRect()` calls in `pointermove`, `pointerup`, and `dblclick` with `getCanvasRect()`, invalidated at the top of `resizeViewport()` (before early return) and on `window` `scroll` (`passive: true`), eliminating synchronous layout reads on every mouse hover frame.
  - **Synchronous initial 3D frame** (`src/main.ts`): call `markSceneDirty(); renderSceneFrame();` right before `requestAnimationFrame(animate)` when `renderEnabled` is true so dismissing `#directory-shell` reveals an already-painted mountain instead of a blank frame.
  - **Hot-path `innerHTML` memoization** (`src/ui/AlpineHud.ts`): memoized `#slope-card-hours` (`lastSlopeCardHoursSig`), `syncTomorrowPreviewUi` (`dataset.tomorrowSig`), and `renderElevationSnowStrip` (`lastSnowLayersHtml`) so ~7 Hz playback ticks skip rebuilding unchanged markup and stop dropping keyboard focus from `.slope-hour-pill` buttons.
  - **Pass runner-up casing polish** (`src/ui/AlpineHud.ts`): replaced uppercase `runner.resort.shortName` with cleaned `runner.resort.name` in the Compare pass-filtered verdict (`+3.4 vs Palisades Tahoe`).
  - **Reduced-motion coverage** (`src/ui/mountain-atlas.css`): added `.render-off-content:has(#hero-region-list:empty) #hero-winner-reason::before` and `#btn-sync-live.spinning` to `@media (prefers-reduced-motion: reduce)` `animation: none;`.
- **Files**: `src/main.ts`, `src/ui/AlpineHud.ts`, `src/ui/mountain-atlas.css`, `IMPROVEMENT_LOG.md`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`productionCssOrder`, `accessibilityHelpers`: `2/2` files, `5/5` tests), Playwright (`regionLanding`, `mountainGraphics`: `11/11` passed). Live QA confirmed `focusResult.sameNode: true` on `.slope-hour-pill` across 850ms of live playback, canvas hover clean before/after resize, `reduced-motion:desktop` & `reduced-motion:mobile` `running: []`, `0` console/page errors, `0` failed local requests, `0` overflow; inspected `desktop-landing-reduced-motion.png`, `desktop-reduced-motion.png`, and `mobile-reduced-motion.png` via `read_file`.
- **Bundle note**: `alpine-hud-*.js` `282.85 kB` (`73.18 kB` gzip) → `283.30 kB` (`73.30 kB` gzip, `+0.45 kB` / `+0.12 kB` gzip); `main-*.js` `46.24 kB` → `46.33 kB` (`+0.09 kB`).

### Cycle 29 — Worker Catalog Trim (`-35.1 KB`) & Lazy HUD Extraction (`-10.07 kB`) (`Track 4A: Worker, HUD & CSS Bundle Diet`)
- **Timestamp**: `2027-01-02 10:58 PST`
- **What changed & why**:
  - **Worker bundle trim** (`vite.config.ts`): passed `plugins: () => [clientCatalogTrim()]` into `worker`, stripping server/importer-only metadata (`geoNamesId`, `mapId`, scraper URLs — all verified `false` in built worker).
  - **Compare helpers moved to lazy `CompareWidgets.ts`**: moved `formatCharacterTag`, `renderComparisonFactorMiniBarsHtml`, `formatSimBenchmarkLine`, `computePassFilteredRecommendation`, `buildResortComparisonCardInnerHtml`, `updateResortComparisonCardDom`, and `renderHeroRegionRowsHtml` out of `AlpineHud.ts`. Kept `lastPickerRecRendered` unset until loaded and preserved Cycle 24 offline fallback + Cycle 27/28 pass-filter verdict fixes.
  - **Conditions helpers moved to lazy `AlpineTelemetryWidgets.ts`**: moved `renderElevationSnowStripHtml` and `renderFactorTipHtml` out of `AlpineHud.ts`, skipping elevation strip work while `#lab-drawer` is closed.
  - **New lazy `src/ui/ResortBrowseController.ts`** (`3.43 kB`): extracted `updateBrowseResultsDom`, `syncBrowseSelectionDom`, and `openDirectoryWeatherDetail`, excluded from `alpine-hud` in `vite.config.ts`, with hover/focus intent prefetch on `#btn-resort-picker` & `#btn-picker-view` and offline `Retry` fallback.
  - Extended `tests/telemetryWidgetsChunk.test.ts` to assert `ResortBrowseController.ts` exclusion and `clientCatalogTrim` in `worker.plugins`.
- **Files**: `vite.config.ts`, `src/ui/CompareWidgets.ts`, `src/ui/AlpineTelemetryWidgets.ts`, `src/ui/ResortBrowseController.ts`, `src/ui/AlpineHud.ts`, `tests/telemetryWidgetsChunk.test.ts`, `IMPROVEMENT_LOG.md`
- **Verification**: `tsc --noEmit`, `pnpm build`, Vitest (`telemetryWidgetsChunk`, `productionCssOrder`, `publishedWeatherEnrich`: `3/3` files, `6/6` tests), Playwright (`regionLanding` + `mountainGraphics` `11/11`, `simulator.e2e.mjs` browse/chooser/compare/conditions/report `7/7`). Live QA verified cold `/` `bad: []`, desktop + mobile Browse (`"niseko"` → `1 playable · 4 mapped`), Compare (`4` cards, H2H ready), Conditions (`3` snow bands + factor tip visible), `0` console/page errors, `0` failed local requests, `0` overflow; inspected `desktop-browse.png`, `desktop-compare.png`, `desktop-conditions.png`, and `mobile-browse.png` via `read_file`.
- **Bundle note**:
  - `resortBenchmark.worker-*.js`: `626.12 kB` → **`591.02 kB`** (**`-35.10 kB`**, `geoNamesId: false`, `mapId: false`, `get-front.php: false`).
  - `alpine-hud-*.js`: `283.30 kB` (`73.30 kB` gzip) → **`273.23 kB`** (`70.05 kB` gzip, **`-10.07 kB` / `-3.25 kB` gzip**; `7` lazy UI chunks total: `ResortNetworkMap`, `CompareWidgets` `18.04 kB`, `AlpineTelemetryWidgets` `15.05 kB`, `ScaleGuideRenderer` `13.16 kB`, `DayPlanPanel` `4.95 kB`, `HourlyForecastChart` `4.93 kB`, `ResortBrowseController` `3.43 kB`). Target `< 265 kB` needs one more ~9 kB cut in Cycle 30.

### Cycle 30 — Safe Shadowed-CSS Pruning & Periodic Full Gate (`Track 4B: CSS Diet & Full Verification`)
- **Timestamp**: `2027-01-02 11:06 PST`
- **What changed & why**:
  - Audited top-level selector overlap between `src/style.css` and `src/ui/mountain-atlas.css` and pruned **`82` unconditionally shadowed declarations** + **`2` fully shadowed dead rules** (`.mobile-touch-btn.is-pressed, .mobile-touch-btn:active` and `#trail-report .report-surfaces label:has(:checked)`) + unused `@keyframes spinSync` from `src/style.css` (`-2,529` source bytes; zero syntax issues, zero `@media` / `prefers-reduced-*` rules touched).
  - Removed the dead shadowed `.selected-slope-card { width: min(276px, ...) }` line left from Cycle 26 inside `src/ui/mountain-atlas.css` (later base rule keeps `304px` and `56px`/`120px` trail-map clearance).
- **Files**: `src/style.css`, `src/ui/mountain-atlas.css`, `IMPROVEMENT_LOG.md`
- **Verification (Periodic Full Gate)**:
  - `npx tsc --noEmit && pnpm build`
  - Full Vitest: **`106/106` files, `762/762` tests passed** (`0` failures)
  - `pnpm self-check`: **`25,147/25,147` runs, `4,108/4,108` lifts** (`0` failures, `ok: true`)
  - Playwright: **`14/14` passed** (`regionLanding`, `mountainGraphics`, `offlineResilience`)
  - Live visual QA (`desktop 1280×800`, `960×700`, `mobile 390×844` + `Ski a run` touch controls): `0` console/page errors, `0` failed local requests, `0` horizontal overflow, `960` `gapX: 56`, `mobile` `touchBtns: 5`; inspected `desktop-sim.png`, `desktop-compare.png`, `960-trail-map.png`, `mobile-sim.png`, and `mobile-ride.png` via `read_file`.
- **Bundle note**: **`main-*.css` dropped from `242.08 kB` (`43.81 kB` gzip) → `240.04 kB` (`43.43 kB` gzip, `-2.04 kB` / `-0.38 kB` gzip)** — now smaller than Wave 1 final (`240.68 kB`) while keeping all Wave 2 tablet & narrow-desktop responsive rules.


### Cycle 31 — Accurate Today↔Tomorrow Compare Cache & Zero-CLS Compare Dialog (`Track 5: Core Decision Flow & CLS`)
- **Timestamp**: `2027-01-02 11:20 PST`
- **What changed & why**:
  - **Eliminated stale Today verdict leak on Compare `Today → Tomorrow` switches** (`src/ui/AlpineHud.ts`): replaced `RegionId`-only `lastPickerRecByRegion` with a composite-key LRU cache (`Map<string, RegionalRecommendation>`, capped at 48) keyed by `${regionId}|${dayKey}|${srcKey}|${riderProfile}|${wxKey}|${crowdBucket}`, plus `lastActiveRecKey`, `lastSavedRecKey`, and `lastRenderedCompareDay`. Added `immediate` parameter to `showComparisonStatus()` to bypass the 200ms skeleton delay on cross-day switches so Today's verdict hides immediately until Tomorrow resolves, added stale-response guards on async `active`/`picker`/`saved` callbacks, and added `cachedActive` fallback to `lastPickerRecByRegion.get(activeKey)` so `Tomorrow → Today` flips back instantaneously with zero skeleton flash.
  - **Eliminated Compare dialog vertical-recentering CLS on mobile & desktop** (`src/ui/mountain-atlas.css`, `index.html`): locked `dialog.resort-picker-dialog[open]` height (`min(760px, calc(100dvh - 24px - env(safe-area-inset-top) - env(safe-area-inset-bottom)))` on desktop, `calc(100dvh - 24px - env(safe-area-inset-top) - env(safe-area-inset-bottom))` on `<=540px`) and added minimal `<style>html,body{margin:0;background:#f9f9f5}</style>` in `index.html` to stop the initial pre-CSS margin shift.
- **Files**: `src/ui/AlpineHud.ts`, `src/ui/mountain-atlas.css`, `index.html`, `IMPROVEMENT_LOG.md`
- **Verification**:
  - `npx tsc --noEmit && pnpm build` (`alpine-hud`: `275.64 kB` / `70.59 kB` gzip)
  - Vitest (`productionCssOrder`, `compareWidgets`, `compareUrlState`): `3/3` files, `9/9` tests passed
  - Playwright (`regionLanding`, `mountainGraphics`, `offlineResilience`): `14/14` passed
  - Live QA (`qa-cycle31.mjs`, detached server `http://localhost:5189/`): `0` console/page errors, `0` failed local requests, `0` horizontal overflow on desktop & mobile; **Mobile Compare CLS `0.1213 → 0.018` (`-85%`)**; **Desktop Compare CLS `0.1929 → 0.0201` (`-90%`)**; `Today → Tomorrow` at 50ms immediately showed skeleton (`"Checking tomorrow’s conditions in Lake Tahoe…"`, `contentHidden: true`) then settled to `Northstar California · 8.5/10 · Powder day`; `Tomorrow → Today` at 50ms hit cache instantly (`statusHidden: true`, `contentHidden: false`, `Kirkwood Mountain`); `5-Day → Open Palisades Tahoe (Tomorrow)` loaded `day=tomorrow` in URL with `Easy Street` selected; `Day plan` Escape restored focus to `#btn-day-plan`; `Ski a run` enter/exit preserved `Tomorrow` and `Easy Street`. Inspected `w2-c31-mobile-compare.png`, `w2-c31-desktop-compare-tomorrow.png`, `w2-c31-desktop-5day.png`, and `w2-c31-desktop-after-return.png` via `read_file`.


### Cycle 32 — Extract `ForecastPilot`, `PassDirectory`, Inspector & Lap Formatters (`Track 4: alpine-hud < 265 kB`)
- **Timestamp**: `2027-01-02 11:27 PST`
- **What changed & why**:
  - **Removed redundant pre-rendered `resortTilesHtml`** (`src/ui/AlpineHud.ts`): eliminated eager DOM generation of hidden comparison cards for every resort on 3D boot (`ensureResortComparisonCard` already builds cards lazily when Compare opens).
  - **Lazy-loaded `ForecastPilot.ts` (`3.0K`)** (`vite.config.ts`, `src/ui/DayPlanPanel.ts`, `src/ui/AlpineHud.ts`): excluded from `alpine-hud` and dynamically imported only on `PILOT_RESORT` (`heavenly-tahoe`).
  - **Lazy-loaded `PassDirectory.ts` (`3.9K`)** (`vite.config.ts`, `src/ui/CompareWidgets.ts`, `src/ui/AlpineHud.ts`): excluded from `alpine-hud`; exported `getResortPasses()` from lazy `CompareWidgets.ts` for pass filters and card pills, and added `ensurePassDirectory()` to populate `#directory-region` & `[data-comparison-region]` (clearing fallback single-option placeholders when `!select.querySelector('optgroup') && select.options.length <= 1`, caught immediately by `offlineResilience.e2e.mjs:106`).
  - **Moved Skier Inspector & Run Complete formatters to lazy `AlpineTelemetryWidgets.ts`** (`src/ui/AlpineTelemetryWidgets.ts`, `src/ui/AlpineHud.ts`): moved `formatArchetype`, `formatSkierState`, `formatSkierInspectorView`, and `buildPlayerLapStatRows` out of `AlpineHud.ts`, prefetching on `setInspectorVisible(true)`.
  - Extended `tests/telemetryWidgetsChunk.test.ts` to assert `ForecastPilot.ts` and `PassDirectory.ts` are excluded from `alpine-hud`.
- **Files**: `vite.config.ts`, `src/ui/AlpineHud.ts`, `src/ui/AlpineTelemetryWidgets.ts`, `src/ui/CompareWidgets.ts`, `src/ui/DayPlanPanel.ts`, `tests/telemetryWidgetsChunk.test.ts`, `IMPROVEMENT_LOG.md`
- **Verification**:
  - `npx tsc --noEmit && pnpm build`
  - Vitest (`telemetryWidgetsChunk`, `productionCssOrder`, `compareWidgets`, `dayPlan`): `4/4` files, `66/66` tests passed
  - Playwright: **`14/14` passed** (`regionLanding`, `mountainGraphics`, `offlineResilience`) + **`5/5` passed** (`simulator.e2e.mjs`: Tab/chooser, browse/search/home, Weather What-If/Share pick/hourly cells, Heavenly pilot, `june-ca`)
  - Live QA (`qa-cycle32.mjs`, detached server `http://localhost:5189/`): cold `/` **`forbidden: []`**, `0` console/page errors, `0` failed local requests, `0` horizontal overflow on desktop & mobile; `directory-region` populated (`54` options), `comparison-region` populated (`60` options), `"niseko"` search (`1 playable · 4 mapped`), Compare Hokkaido `Epic` filter (`Rusutsu Resort · 8.5/10`), Skier Inspector (`Ski Patrol #3 · Ski · 36 km/h · Corduroy`). Inspected `w2-c32-desktop-inspector.png`, `w2-c32-desktop-browse.png`, `w2-c32-desktop-compare-epic.png`, and `w2-c32-mobile-browse.png` via `read_file`.
- **Bundle note**: **`alpine-hud-*.js`: `275.64 kB` (`70.59 kB` gzip) → `264.45 kB` (`66.67 kB` gzip, `-11.19 kB` / `-3.92 kB` gzip)** — cleanly **below the `265 kB` Wave 2 target** (`-18.85 kB` from Wave 2 start `283.30 kB`, `-47.57 kB` from Wave 1 peak `312.02 kB`), now with **`9` lazy UI chunks** (`ResortNetworkMap`, `AlpineTelemetryWidgets` `18K`, `CompareWidgets` `18K`, `ScaleGuideRenderer` `13K`, `DayPlanPanel` `4.8K`, `HourlyForecastChart` `4.8K`, `PassDirectory` `3.9K`, `ResortBrowseController` `3.4K`, `ForecastPilot` `3.0K`).


### Cycle 33 — Narrow-Desktop Left-Rail Legend Fit & Web Interface Audit (`Track 1/4: Narrow-Desktop Craft & A11y`)
- **Timestamp**: `2027-01-02 11:30 PST`
- **What changed & why**:
  - Updated `@media (min-width: 960px) and (max-width: 1120px) and (min-height: 600px)` and placed `@media (min-width: 960px) and (min-height: 600px) and (max-height: 740px)` strictly after it in `src/ui/mountain-atlas.css` so `Snow on the Slopes` renders on a single crisp line inside the `224px` rail (`16.5px`, `22px` icon, `white-space: nowrap`) and the `Predicted snow surface` legend fits completely above the fold on both `960×700` and `1024×768` without scrolling or clipping.
  - Audited `src/ui/DayPlanPanel.ts`, `src/ui/ResortNetworkMap.ts`, `src/ui/TrailReportForm.ts`, `src/ui/trailReportMarkup.ts`, and `src/landing/landing.css` against `web-design-guidelines` — all clean (proper labels, `aria-live`, inline validation + focus, abort timeout, retry/offline hints, `autocomplete`/`spellcheck`, focus-visible replacement on search input, zero `transition: all`).
- **Files**: `src/ui/mountain-atlas.css`, `IMPROVEMENT_LOG.md`
- **Verification**:
  - `npx tsc --noEmit && pnpm build`
  - Vitest (`productionCssOrder`): `2/2` passed
  - Playwright (`regionLanding`, `mountainGraphics`): `11/11` passed
  - Live QA (`qa-cycle33.mjs`, detached server `http://localhost:5189/`): `0` console/page errors, `0` failed local requests, `0` horizontal overflow across all 4 viewports:
    - `960×700`: `tbScrollH: 700/700`, `legBottom: 693/700`, `legendClippedBottom: false`, `mastH: 28`, `mastOverflowsRail: false`
    - `1024×768`: `tbScrollH: 768/768`, `legBottom: 759/768`, `legendClippedBottom: false`, `mastH: 29`, `mastOverflowsRail: false`
    - `1280×800`: `tbScrollH: 800/800`, `legBottom: 790/800`, `legendClippedBottom: false`
    - `390×844`: `overflowX: 0`
  - Inspected `w2-c33-960x700.png`, `w2-c33-1024x768.png`, `w2-c33-1280x800.png`, and `w2-c33-390x844.png` via `read_file`.


## Wave 2 Summary (Cycles 26–33)

**Branch**: `polish/autonomous-ux-perf-pass` (`05c3992`..`3916f06`, built on Wave 1 `1721f0e`; `main` & `dev` untouched, zero Vercel deploys)

| Cycle | Commit | Track | Key Improvement |
| --- | --- | --- | --- |
| 26 | `05c3992` | Tablet & Narrow-Desktop Craft | Fixed `960–1120px` dock/trail-map layout (`56px` / `120px` clearance), compact left-rail rhythm, and `720–959px` tablet portrait Selected Slope Card (`388px`) |
| 27 | `ffbbd26` | Worst-Case & Resilience | Ordered hazard severity before `Good` badge, guarded stale `windHoldActive`, fixed Compare pass-filter verdict leak, added Open-Meteo `fetchMissingBatchSafe()` dedupe/cooldown (`19–20` → `3` 429s, `0` during rapid switching) |
| 28 | `d09774d` | Frame Budget & Motion | Cached `canvas.getBoundingClientRect()` on resize/scroll, painted first frame before rAF, memoized playback DOM writes (`#slope-card-hours`, `syncTomorrowPreviewUi`, `renderElevationSnowStrip`), finished `prefers-reduced-motion` |
| 29 | `1980e4b` | Worker & HUD Diet (A) | Added `clientCatalogTrim()` to `worker.plugins` (`resortBenchmark.worker` `-35.10 kB`), extracted lazy `ResortBrowseController.ts` & moved Compare/Telemetry helpers (`alpine-hud` `-10.07 kB`) |
| 30 | `f1db915` | CSS Diet (B) & Mid-Gate | Pruned `82` unconditionally shadowed declarations, `2` dead full rules, unused `@keyframes spinSync`, and shadowed slope-card width (`main-*.css` `-2.04 kB`) |
| 31 | `bc2526b` | Decision Flow & CLS | Keyed Compare cache by `regionId|day|src|profile|wx|crowd` with immediate cross-day skeleton & `Tomorrow → Today` cache hit; locked `dialog.resort-picker-dialog[open]` height (**Mobile CLS `0.1213 → 0.018` (`-85%`), Desktop CLS `0.1929 → 0.0201` (`-90%`)**) |
| 32 | `5e4009d` | HUD Diet (C) (`< 265 kB`) | Removed eager `resortTilesHtml`, lazy-loaded `ForecastPilot.ts` (`3.0K`) & `PassDirectory.ts` (`3.9K`), moved Skier Inspector & Run Complete formatters to `AlpineTelemetryWidgets.ts` (`alpine-hud` `264.45 kB` / `66.67 kB` gzip) |
| 33 | `3916f06` | Narrow-Desktop & A11y | Kept `Snow on the Slopes` single-line inside `224px` rail and fitted `Predicted snow surface` legend completely above the fold at `960×700` (`693/700`) and `1024×768` (`759/768`); audited `DayPlanPanel`, `ResortNetworkMap`, `TrailReportForm`, and `landing.css` against `web-design-guidelines` |

### Key Wave 2 Deltas
- **`alpine-hud-*.js`**: `283.30 kB` (`73.30 kB` gzip) → **`264.45 kB` (`66.67 kB` gzip)** (**`-18.85 kB` / `-6.63 kB` gzip**; `-47.57 kB` from Wave 1 peak `312.02 kB`), now with **`9` lazy UI chunks** (`ResortNetworkMap` `30.79 kB`, `CompareWidgets` `18.25 kB`, `AlpineTelemetryWidgets` `18K`, `ScaleGuideRenderer` `13K`, `DayPlanPanel` `4.8K`, `HourlyForecastChart` `4.8K`, `PassDirectory` `3.9K`, `ResortBrowseController` `3.4K`, `ForecastPilot` `3.0K`).
- **`resortBenchmark.worker-*.js`**: `626.12 kB` → **`591.02 kB` (`-35.10 kB`, `577K` on disk)** with catalog metadata trimmed.
- **`main-*.css`**: `242.08 kB` (`43.81 kB` gzip) → **`240.04 kB` (`43.43 kB` gzip, `235K` on disk)**.
- **Compare CLS**: Mobile **`0.1213 → 0.018` (`-85%`)**; Desktop **`0.1929 → 0.0201` (`-90%`)**.
- **Open-Meteo 429s**: `19–20` duplicate 429s → **`3` total (`0` during rapid switching)**.

### Final Wave 2 Verification Gate (`2027-01-02 11:37 PST`)
- `npx tsc --noEmit && pnpm build`: **PASS**
- `pnpm test` (Vitest): **`106/106` files, `762/762` tests passed** (`0` failures)
- `pnpm self-check`: **`ok: true`**, `264` resorts, **`25,147/25,147` run alignments, `4,108/4,108` lift alignments** (`0` failed)
- Full Playwright E2E suite (`regionLanding`, `mountainGraphics`, `snowReport`, `offlineResilience`, `publicMappedWeather`, `simulator`): **`150/150` passed (`3.7m`)** on detached server (`http://localhost:5189/`)
- Final live visual QA (`qa-wave2-final.mjs`):
  - Cold Landing (`1280×800`, `390×844`): **`forbidden: []`**, `overflowX: 0`, `0` console/page/local errors
  - Simulator (`1280×800`, `768×1024`, `960×700`, `390×844`): `overflowX: 0`, `legendClippedBottom: false`, `0` console/page/local errors
  - All 6 screenshots visually inspected via `read_file` (`w2-final-landing-desktop.png`, `w2-final-landing-mobile.png`, `w2-final-sim-desktop.png`, `w2-final-sim-tablet.png`, `w2-final-sim-narrow.png`, `w2-final-sim-mobile.png`).


### Cycle 34 — Short Landscape 3D Viewport Rescue + Conditions & Settings Fold Craft (`Wave 3`)
- **Timestamp**: `2027-01-02 11:55 PST`
- **What changed & why**:
  - **Short landscape phone (`@media (max-height:540px) and (orientation:landscape)`)** (`src/ui/mountain-atlas.css`): collapsed `#forecast-dock` onto a compact single-row header (`Today/Tomorrow`, `08:30`, `Base temp`, `Summit wind` inline) with compact playback, tick labels, and details row, cutting dock height from **`184px → 128px` (`-56px`)** and expanding visible 3D mountain height from **`92px → 208px`** on `844×390` (`193px` on `667×375`) with zero overlap and zero horizontal overflow.
  - **Conditions → Report (`#lab-drawer`) fold craft** (`src/ui/mountain-atlas.css`): tightened vertical spacing/padding on desktop & mobile (`<=540px`) and increased desktop drawer `max-height` breathing room (`calc(100dvh - var(--forecast-height,130px) - 34px)`) so the entire **`5-day snow & wind outlook`** strip (all 5 days, snowfall totals, min/max temps, and `Wind`/`Rain` badges) fits completely above the fold on both `1280×800` and `390×844`.
  - **Mobile Settings drawer (`#view-settings` on `<=540px`)**: tightened section padding/gaps while keeping controls `>=38px` so `Save snapshot`, `Units & scoring guide`, and `Night lighting` all sit completely visible above the bottom fold without clipping.
- **Files**: `src/ui/mountain-atlas.css`, `IMPROVEMENT_LOG.md`
- **Verification**:
  - `npx tsc --noEmit && pnpm build`
  - Vitest (`productionCssOrder`): `2/2` passed
  - Playwright (`regionLanding`, `mountainGraphics`): `11/11` passed
  - Live QA (`qa-cycle34.mjs`, detached server `http://localhost:5189/`): `0` console/page errors, `0` failed local requests, `0` horizontal overflow across `844×390` (`fdH: 128`, `visibleCanvasH: 208`, `overlapScFd: false`), `667×375` (`fdH: 128`, `visibleCanvasH: 193`, `overlapScFd: false`), `1280×800`, and `390×844`. Visually inspected `w3-c34-landscape-844x390.png`, `w3-c34-landscape-667x375.png`, `w3-c34-desktop-conditions.png`, `w3-c34-mobile-conditions.png`, and `w3-c34-mobile-settings.png` via `read_file`.


### Cycle 35 — Day Plan Layout-Matching Skeleton & Whole-Resort Trail Map Fold (`Wave 3`)
- **Timestamp**: `2027-01-02 11:57 PST`
- **What changed & why**:
  - **Day Plan (`#day-plan`) immediate heading + delayed layout-matching skeleton** (`src/ui/AlpineHud.ts`, `src/ui/mountain-atlas.css`): populated `#plan-resort` synchronously with `snap.resort.name` so the header never renders blank while `DayPlanPanel.ts` loads; replaced `"Loading day plan…"` with a 3-row dark-theme `.plan-skel-row` shimmer (reusing `atlas-skel-shimmer`, honoring `prefers-reduced-motion: reduce`), delayed by `150ms` via `planSkelTimer` (cleared on close, resolve, or error) with proper `aria-busy` toggling.
  - **Whole-Resort Trail Map (`#trail-map-card`) above-the-fold polish** (`src/ui/mountain-atlas.css`): tightened vertical rhythm across `.network-scopes`, `#resort-network-map`, `#btn-whole-resort-3d`, `.network-areas button`, `.network-zones`, and non-expanded `.network-traces` (`clamp(138px, 21dvh, 178px)`) so the entire first `Compare mountain zones` card (`Aerial Tram` + metadata line) fits cleanly above the fold on both `1280×800` and `390×844` without clipping.
- **Files**: `src/ui/AlpineHud.ts`, `src/ui/mountain-atlas.css`, `IMPROVEMENT_LOG.md`
- **Verification**:
  - `npx tsc --noEmit && pnpm build` (`alpine-hud`: `265.38 kB` / `66.89 kB` gzip)
  - Vitest (`dayPlanPanel`, `productionCssOrder`): `2/2` files, `4/4` tests passed
  - Playwright (`regionLanding`, `mountainGraphics`, `offlineResilience`): `14/14` passed
  - Live QA (`qa-cycle35.mjs`, detached server `http://localhost:5189/`): `0` console/page errors, `0` failed local requests, `0` horizontal overflow on desktop & mobile; Day Plan `#plan-resort` populated immediately (`"Palisades Tahoe"`), loaded `4` legs with `aria-busy` cleared; Whole-Resort Trail Map **`firstZoneFits: true`** on desktop (`566 <= 624`) and mobile (`629 <= 667`). Inspected `w3-c35-desktop-day-plan.png`, `w3-c35-desktop-trail-map.png`, `w3-c35-mobile-day-plan.png`, and `w3-c35-mobile-trail-map.png` via `read_file`.


### Cycle 36 — Fix Short-Landscape Riding Dock Collision, Prefetch `Run complete` Stats & Modal Fit (`Wave 3`)
- **Timestamp**: `2027-01-02 12:03 PST`
- **What changed & why**:
  - **Fixed short-landscape `Ski a run` dock collision** (`src/ui/mountain-atlas.css`): Cycle 34's landscape rule overrode `.is-riding .forecast-dock { display: none; }`, leaving `#forecast-dock` visible underneath touch controls (`◄`/`►` over `Pause`/`1×`, `Brake`/`Tuck`/`Jump` over `Model accuracy`/`Hourly forecast`). Scoped the rule with `#hud-root:not(.is-riding):not(:has(#ride-results:not([hidden])))` and explicitly hid `.forecast-dock` when riding or showing `#ride-results` in short landscape.
  - **Centered & fitted `Run complete` modal (`#ride-results`) in short landscape** (`src/ui/mountain-atlas.css`): shifted `top: calc(50% + 22px)` with compact padding (`#ride-lap-title`, `#ride-lap-stats div`, `.ride-run-actions .hud-btn`) so all 6 stats and all 3 action buttons clear the `48px` top bar and fit inside `844×390` (`fits: true`).
  - **Prefetched `AlpineTelemetryWidgets.ts` on entering `Ski a run`** (`src/ui/AlpineHud.ts`): ensures `showPlayerLapSummary()` renders all 6 stat cells (`Run time`, `Vertical`, `Top speed`, `Peak carve`, `Snow surface`, `Air time`) on frame 0 with zero blank flash.
  - Added `#trail-report { margin-bottom: 10px; }` for breathing room above `"Routes are simulated."`.
- **Files**: `src/ui/mountain-atlas.css`, `src/ui/AlpineHud.ts`, `IMPROVEMENT_LOG.md`
- **Verification**:
  - `npx tsc --noEmit && pnpm build`
  - Vitest (`productionCssOrder`): `2/2` passed
  - Playwright (`snowReport`, `mountainGraphics`): `8/8` passed
  - Live QA (`qa-cycle36.mjs`, detached server `http://localhost:5189/`): `0` console/page errors, `0` failed local requests, `0` horizontal overflow across desktop (`1280×800`), mobile (`390×844`), and short landscape (`844×390`); `dockH: 0` during riding & results on all 3 viewports; `statCells: 6` on frame 0; landscape `LANDSCAPE_RESULTS: {"tbB":48,"rrTop":143,"rrB":291,"vpH":390,"fits":true}`. Inspected `w3-c36-ride-landscape.png`, `w3-c36-results-landscape.png`, `w3-c36-results-desktop.png`, `w3-c36-results-mobile.png`, and `w3-c36-report-desktop.png` via `read_file`.


### Cycle 37 — Landing Page Empty-Search Recovery & Results-List `Escape` UX (`Wave 3`)
- **Timestamp**: `2027-01-02 12:05 PST`
- **What changed & why**:
  - **Added 1-tap region recovery to Landing Page zero-results search** (`src/landing/entry.ts`): extracted `buildCompareRegionsGrid()` (avoiding duplicate heading IDs) and rendered `"Or compare a region"` with all 6 region pills (`Lake Tahoe`, `Colorado`, `Pyeongchang & Gangwon`, `Hokkaido`, `Swiss Alps`, `French Alps`) directly below `Clear search` when a search yields 0 matches.
  - **Added `Escape` key handler inside search results** (`src/landing/entry.ts`): pressing `Escape` while focused on a search result or `Clear search` clears the query, re-renders, and restores focus cleanly to the search input.
  - Audited `My mountains` (`5–6` saved resorts via `alpineski_user_prefs_v1`), Hangul search (`"평창"` → `Phoenix Pyeongchang Snow Park`), `/` shortcut, and `40×40px` `.watchlist-unstar-btn` targets across `1280×800`, `768×1024`, and `390×844`.
- **Files**: `src/landing/entry.ts`, `IMPROVEMENT_LOG.md`
- **Verification**:
  - `npx tsc --noEmit && pnpm build`
  - Playwright (`regionLanding.e2e.mjs`): `5/5` passed (`5.9s`)
  - Live QA (detached server `http://localhost:5189/`): `forbidden: []`, `errs: []`, `overflowX: 0` on desktop (`1280×800`), tablet (`768×1024`), and mobile (`390×844`); empty search showed `pillCount: 6`; `Escape` cleared query and returned focus (`focused: true`). Inspected `w3-c37-watchlist-desktop.png`, `w3-c37-watchlist-tablet.png`, `w3-c37-watchlist-mobile.png`, `w3-c37-search-hangul.png`, `w3-c37-empty-desktop.png`, and `w3-c37-empty-mobile.png` via `read_file`.


### Cycle 38 — Dead CSS Pruning, Silent-Catch Audit & Mid-Wave Full Gate (`Wave 3`)
- **Timestamp**: `2027-01-02 12:09 PST`
- **What changed & why**:
  - **Pruned `21` verified dead CSS class selectors** (`-52` net lines across `src/style.css` and `src/ui/mountain-atlas.css`), after verifying zero literal or dynamic template-literal hits in `src/`, `tests/`, and `index.html`: `unit-toggle-btn`, `action-btn-primary`, `live-source-meta.is-modified`, `trail-map-card.is-collapsed`, `trail-step-btn`, `sim-speed-seg`, `best-pick-nudge`, `resort-picker-trigger.is-regional-winner`, `simple-more-summary`, `trail-mini-pins-btn`, `trail-collapse-btn`, `trail-pod-sub`, `simple-verdict.is-tier-{good,warn,low}`, `inline-help-link`, `adv-chevron`, and `forecast-meta-line`. (Preserved all dynamic prefixes `diff-*`, `tier-*`, `map-landmark-*`, and `is-*` used by `ResortNetworkMap.ts`.)
  - **Audited all `13` non-storage `catch {}` blocks** across `src/main.ts`, `src/ui/AlpineHud.ts`, `src/ui/ReportSignIn.ts`, `src/ui/ResortNetworkMap.ts`, and `src/ui/pointForecastView.ts`: all already include proper user fallbacks (manual URL inputs, Retry buttons, offline detection, stale-generation guards, cached fallbacks). Zero unnecessary churn.
- **Files**: `src/style.css`, `src/ui/mountain-atlas.css`, `IMPROVEMENT_LOG.md`
- **Verification (Mid-Wave Full Gate)**:
  - `npx tsc --noEmit && pnpm build` (`main-*.css`: `244.67 kB` / `44.11 kB` gzip; `239K` on disk)
  - Full Vitest: **`106/106` files, `762/762` tests passed**
  - `pnpm self-check`: **`ok: true`**, `264` resorts, **`25,147/25,147` run alignments, `4,108/4,108` lift alignments**
  - Playwright: **`14/14` passed** (`regionLanding`, `mountainGraphics`, `offlineResilience`)
  - Live QA: `desktop` & `mobile` `overflowX: 0`, `errs: []`; inspected `w3-c38-desktop.png` and `w3-c38-mobile.png` via `read_file`.


### Cycle 39 — Mobile H2H Selector Stack & Scale Guide Clearance (`Wave 3`)
- **Timestamp**: `2027-01-02 12:14 PST`
- **What changed & why**:
  - **Stacked mobile Head-to-Head selectors** (`src/ui/mountain-atlas.css` inside `@media (max-width: 540px)`): changed `#picker-h2h-card .picker-h2h-sels` to a clean full-width single column with centered `vs` label and `36px` tap height so names like `#3 Palisades Tahoe` never truncate mid-word on `390×844` phones.
  - **Added bottom dock clearance on desktop `#scale-guide-popover`** (`src/ui/mountain-atlas.css`): set `max-height: calc(100dvh - var(--forecast-height,130px) - 44px)` so the Model accuracy modal clears `#forecast-dock` cleanly without touching its top edge (while keeping `#lab-drawer` at `-34px` so all 5-day Conditions pills remain visible).
  - Audited Hourly Forecast Chart (`Temperature` tab + expanded `Hourly breakdown`), `My Mountains` (`5` live-seeded resorts across Lake Tahoe, Whistler, Niseko), `5-Day` matrix, and `Scale Guide` across `1280×800`, `768×1024`, and `390×844`.
- **Files**: `src/ui/mountain-atlas.css`, `IMPROVEMENT_LOG.md`
- **Verification**:
  - `npx tsc --noEmit && pnpm build`
  - Vitest (`productionCssOrder`): `2/2` passed
  - Live QA (`qa-cycle39-audit.mjs`, detached server `http://localhost:5189/`): `0` errors, `0` failed local requests, `0` horizontal overflow across desktop (`1280×800`), tablet (`768×1024`), and mobile (`390×844`). Inspected `w3-c39-hourly-desktop.png`, `w3-c39-hourly-mobile.png`, `w3-c39-compare-saved-tablet.png`, `w3-c39-compare-saved-mobile.png`, `w3-c39-5day-saved-tablet.png`, `w3-c39-5day-saved-mobile.png`, `w3-c39-scale-guide-desktop.png`, and `w3-c39-scale-guide-mobile.png` via `read_file`.