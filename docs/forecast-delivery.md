# Shared forecasts and pass coverage

The browser reads same-origin published JSON. It renders the selected hour and simulates riders locally. The default trail forecasts and day planner use the published hourly results when the engine version, calibration, mapped sector, trail order and simulation settings match. Custom weather, crowd and grooming settings run locally. A matching live forecast includes a link to the archived edition.

## Publishing the playable demo

Use this static build for the preset-only simulator or to roll back the live beta. Build into a fresh staging directory so the deployment upload contains only the built page, game assets and terrain. The [public app](https://snow-on-the-slopes.vercel.app) uses the Heavenly beta build described below.

```sh
stage="$(mktemp -d "${TMPDIR:-/tmp}/snow-on-the-slopes-vercel-XXXXXX")"
mkdir -p "$stage/.vercel/output"
pnpm build:demo --outDir "$stage/.vercel/output/static"
cat > "$stage/.vercel/output/config.json" <<'JSON'
{"version":3,"routes":[{"src":"^/$","dest":"/index.html"},{"handle":"filesystem"}]}
JSON
vercel deploy --prebuilt --prod --project snow-on-the-slopes --scope agkee --yes --cwd "$stage"
```

After deploying, check the production URL without a Vercel session. Load a resort, open the day plan and start a run. [Vercel prebuilt deployments](https://vercel.com/docs/cli/deploying-from-cli#deploying-from-local-build-prebuilt)

## Heavenly live beta

The Vercel staging build includes the registered simulator maps, named area links, group destinations and terrain guides. Elevation and map packages load when a visitor opens a mountain. The last published list recorded 32 maps. Run `pnpm validate:map-alignment` against the next release and verify its picker and direct links before publishing. Published weather covers Heavenly, Bruson and Grouse Mountain. Other playable maps offer weather presets. [Last published map cohort](../config/public-resorts.json)

The same public URL serves the Heavenly live beta. Vercel's private `heavenly-publish` function runs every 15 minutes from 05:00 through 18:59 Pacific. The scheduler may delay each run within its timing window. The function fetches Heavenly's two weather points, uses the shared snow model, and commits the immutable compressed forecast and first eligible trail-hours together in Neon. Public reads cache the latest edition for a short time. The app labels stale forecasts and shows when the forecast was published and whether current lift status can be verified. [Vercel Schedules limits](https://vercel.com/docs/schedules/limits)

### Public weather for Bruson and Grouse Mountain

After each closed ski day the independent Mac job scores the first-issued forecasts against available observations and evaluates a calibration candidate. This continues alongside service development. [Nightly timing, receipts and recovery](conditions-validation.md#daily-feedback-batch)

The detached Mac backend with `ALPINE_R2_OFFLOAD=1` publishes at startup and every 30 minutes. It requests the existing two-elevation forecast through loopback, verifies the immutable edition and latest pointer in private R2, then copies the exact edition into a compressed Neon serving cache. Each resort holds up to 48 distinct issues, about a day at normal cadence. Older editions remain in private R2 and can be retrieved through the Mac archive. Vercel reads the serving cache with its existing database role and caches successful latest reads for 60 seconds. Visitors never cause a weather-provider request. The first two serving copies totaled 14,921 compressed bytes.

Apply [the serving table migration](../server/public-mapped-forecasts.sql) once with the Mac database owner. The hosted role has SELECT on this table. To retry a missed write, run `node --env-file-if-exists=server/.env scripts/publish-public-mapped.mjs` on the Mac. A retry verifies the archive again and cannot rewind the public forecast. Check `pnpm dev:status`, the detached backend log at `/tmp/alpine-ski-5191.log`, and both public latest endpoints after a restart.

The map and day plan display the original publication time in the resort’s time zone. An issue at least 45 minutes old, an outdated provider observation, or a failed refresh with a saved edition shows **Stale weather**. A failed first load shows **Live forecast unavailable · showing preset**. Trail surface and lap estimates are experimental. [Four-week service plan](service-improvement-plan.md)

### Seven-day delivery reliability, capacity & failure-recovery audit · December 5, 2026

Read-only audit covering **2026-11-29 through 2026-12-05** (`10:45 PT` / `18:45 UTC` cutoff) across Neon (`heavenly_beta_editions`, `public_mapped_forecasts`), the detached Mac backend (`/tmp/alpine-ski-5191.log`, `~/.alpine-ski-sim/public-forecasts/.weather-inputs.sqlite`), and live public endpoints (`https://snow-on-the-slopes.vercel.app/forecasts/*/latest.json`). All checkpoints include stale and missing windows in the denominator.

#### 1. Measured delivery freshness (overall & ski hours)

| Public resort & publisher | Window measured | Overall scheduled freshness | Ski-hours freshness (08:00–16:00 local) | Notes |
| --- | --- | ---: | ---: | --- |
| **Heavenly** (`heavenly-tahoe`, Vercel 15-min cron 05:00–18:59 PT) | 2026-11-29 → 2026-12-05 (`350` editions) | `344 / 360` (`95.6%`) | `203 / 204` (`99.5%`) | 1 stale ski-hour checkpoint (Nov 30); early-morning gap on Dec 1 (`49/56` editions). Live `v5-opening-depth/1` on `2026-12-05T18:35Z`. |
| **Bruson** (`epic-bruson-ch`, Mac 30-min → R2 → Neon) | Retained 48-slot window `12-03T08:37Z` → `12-05T18:45Z` | `48 / 116` (`41.4%`) · pre-outage `47 / 58` (`81.0%`) | `26 / 44` (`59.1%`) · pre-outage `25 / 26` (`96.2%`) | Frozen at `2026-12-04T13:37:45Z` (`v4-operations/1`, `29.1 h` outage). Pre-outage gap was `330 min` overnight on Dec 3 (`429`). |
| **Grouse Mountain** (`ikon-grouse-mountain`, Mac 30-min → R2 → Neon) | Retained 48-slot window `12-03T08:37Z` → `12-05T18:45Z` | `47 / 116` (`40.5%`) · pre-outage `46 / 58` (`79.3%`) | `9 / 40` (`22.5%`) · pre-outage `9 / 16` (`56.3%`) | Same `29.1 h` freeze at `2026-12-04T13:37:45Z`. Pre-outage `330 min` Dec 3 Open-Meteo `429` pause (`18:30–00:00Z`) hit `10:30–16:00 PST`. |

**Root cause of Bruson & Grouse Dec 4 staleness (`v4` vs Heavenly `v5`):**
1. **Primary outage (non-interactive Wrangler OAuth failure):** `scripts/publish-public-mapped.mjs` (scheduled every 30 min by `server/forecast-schedule.mjs` under `ALPINE_R2_OFFLOAD=1`) invokes `openR2ArchiveStore()` on line 9 *before* fetching local forecasts. Because `server/.env` configured interactive `ALPINE_R2_WRANGLER_DIR` without `CLOUDFLARE_API_TOKEN` or scoped S3 R2 keys, Wrangler threw `UserError: In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment variable for wrangler to work` on every 30-minute run (and hourly R2 offload) since `2026-12-04T13:37:45Z`. Because Bruson and Grouse are on-demand mapped resorts (outside the 55-resort `publish-forecasts.mjs` loop), neither their local disk files nor R2/Neon updated past `v4-operations/1`.
2. **Compounding provider ceiling:** Even when R2 auth was working, the Mac's shared Open-Meteo free quota (`10,000` weighted units/day) hit `HTTP 429` (`remaining: 0`, paused until UTC midnight) on **4 of 7 UTC days** (Nov 29, Dec 3, Dec 4, Dec 5). Heavenly remained unaffected because Vercel's `heavenly-publish` cron runs from its own cloud IP (`~56` reqs/day) and writes directly to Neon.

#### 2. Measured bytes per resort-day, storage & provider budget

| Metric | Heavenly (Vercel, ~54.5 ed/day) | Bruson (Mac, 48 ed/day) | Grouse (Mac, 48 ed/day) | 3-resort public total | Projected 20-resort cohort |
| --- | ---: | ---: | ---: | ---: | ---: |
| Uncompressed JSON / resort-day | `1.96 MB` (`35.9 KB/ed`) | `1.99 MB` (`41.5 KB/ed`) | `1.72 MB` (`35.9 KB/ed`) | `5.67 MB/day` | `~38 MB/day` |
| Gzipped payload / resort-day | `414.7 KB` (`7.6 KB/ed`) | `406.1 KB` (`8.5 KB/ed`) | `363.0 KB` (`7.6 KB/ed`) | `1.18 MB/day` | `~7.9 MB/day` |
| Monthly R2 storage (gzipped) | `12.4 MB/mo` | `12.2 MB/mo` | `10.9 MB/mo` | `35.5 MB/mo` (`0.35%` of 10 GB) | `~237 MB/mo` (`2.4%` of 10 GB) |
| Neon steady-state cache (48 slots) | full history (`~12.4 MB/mo`) | `406 KB` | `363 KB` | `~13.2 MB` | `~20 MB` |
| R2 Class A / B ops (30-min mirror) | n/a (Neon) | `96` PUT / `~192` HEAD+GET/day | `96` PUT / `~192` HEAD+GET/day | `~5.8k` A / `~11.5k` B / mo | `~58k` A (`5.8%`) / `~115k` B (`1.2%`) / mo |

**Mac 7-day Open-Meteo usage (`pnpm forecasts:usage`, Nov 29 – Dec 5 UTC):** `770`–`1,526` HTTP requests/day (`4,516`–`8,252` requested locations/day across 55 scheduled resorts + ~232 directory destinations), hitting `HTTP 429` (`remaining: 0 / 10,000`, `86,400 s` window) on **4 of 7 days** (Nov 29, Dec 3, Dec 4, Dec 5 at `16:40Z`). By contrast, `mapped_budget` used only `14`–`113` of `240` daily mapped attempts/day, and the `60 s` burst window stayed healthy (`379 / 600` remaining).

#### 3. Isolated failure & recovery rehearsals (`tests/deliveryRecoveryRehearsal.test.mjs`)

All three Priority 4 failure modes were rehearsed in complete local isolation (scratch temp directories, in-memory SQLite, mock Neon cache, and in-memory flaky R2 store — zero live mutations):

1. **Publisher crash / restart mid-cycle:** Orphaned `.tmp` file + aborted/incomplete feed left last-good `latest.json` serving `200`, preserved first-issued opening trail-hours in SQLite without overwriting, and recovered cleanly to the next revision within 1 cycle (`immutable` prior revision remained readable).
2. **Database outage during publication / capture:** `mappedWeatherHandler` returned honest `503` (`Cache-Control: no-store`), local `mappedForecastReader` continued serving cached `latest.json`, failed Neon cache writes left existing slots untouched, and DB restoration resumed cleanly with zero duplicate rows. Fixed `server/publish-forecasts.mjs` so a feedback-DB outage no longer aborts `publishDirectoryWeather`.
3. **Archive / R2 mirror outage (read & write failures):** Simulated R2 auth/write failure and corrupted verification read both aborted before advancing `latest.json`; origin misses during R2 read outage returned honest `503` (`Cache-Control: no-store`); restoring R2 restored `latest.json` pointer parity and `200 immutable` historical reads on the next cycle. Fixed `server/r2-forecast-store.mjs` so explicit non-interactive S3 R2 credentials (`ALPINE_R2_ACCESS_KEY_ID` / `ALPINE_R2_SECRET_ACCESS_KEY`) always take precedence over interactive `ALPINE_R2_WRANGLER_DIR`.

#### 4. Measured limiting resource & recommendation before expanding the public cohort

- **Storage and Neon/R2 ops are NOT the bottleneck** (`< 1%` of free-tier R2 storage and Class A/B limits even at 3×–6× the current cohort).
- **The two measured limiting resources are:**
  1. **Non-interactive R2 credentials on the Mac publisher:** Replace interactive Wrangler OAuth (`ALPINE_R2_WRANGLER_DIR`) with scoped S3 R2 access keys (`ALPINE_R2_ACCESS_KEY_ID` / `ALPINE_R2_SECRET_ACCESS_KEY`) or `CLOUDFLARE_API_TOKEN` in `server/.env` and restart the detached backend so `publish-public-mapped.mjs` and hourly offload recover cleanly.
  2. **Open-Meteo's `10,000`-unit/day free quota on the Mac's shared IP:** Currently saturating `57%` of days (`4/7`) because all 55 local scheduled resorts + ~232 directory resorts share one free IP quota. **Before enabling another public resort cohort:** either (a) configure a paid commercial `OPEN_METEO_API_KEY` (explicit owner approval required), (b) move public mapped cohort publishing into Vercel's cloud cron (like Heavenly) or trim local 15-min polling for non-public resorts to 60 min so public resorts never starve on the Mac's shared quota, and (c) re-measure 7 consecutive days at `>= 98%` ski-hour freshness across all public resorts.

#### 5. Verified 24-hour Mac `60`-min / `12`-h free-allowance close · December 8, 2026 UTC

Following restoration of scoped R2 S3 credentials in `server/.env` and tightening the Mac scheduler to `LOCAL_FORECAST_PUBLISHER_MINUTES = 60` / `DIRECTORY_WEATHER_REFRESH_HOURS = 12` (`8da2178`), the full 24-hour `2026-12-08` UTC operating day (`pnpm forecasts:usage`, verified at `2026-12-09T00:05Z`) completed cleanly with **zero Open-Meteo `HTTP 429` rate limits** — the first rate-limit-free UTC day since December 2:

| UTC Date | Cadence | `current` (reqs / locs / 429) | `directory` (reqs / locs / 429) | `hourly` (reqs / locs / 429) | 24h Total (reqs / locs / 429) |
| --- | --- | ---: | ---: | ---: | ---: |
| `2026-12-06` | `30m / 6h` | `242 / 1,188 / 0` | `48 / 928 / 0` | `340 / 1,478 / 1` | `630 / 3,594 / 1` |
| `2026-12-07` | `30m / 6h` | `198 / 966 / 0` | `48 / 928 / 0` | `323 / 1,444 / 2` | `569 / 3,338 / 2` |
| **`2026-12-08`** | **`60m / 12h`** | **`144 / 616 / 0`** | **`24 / 464 / 0`** | **`440 / 1,920 / 0`** | **`608 / 3,000 / 0`** |

- All `62` scheduled Dec 8 resort publications saved with `0` `weather-http-429` events after `2026-12-08T00:00Z` (the 4 `2026-12-08` JST Japan `429` rows occurred at `2026-12-07T20:22Z–23:52Z`, prior to UTC midnight reset).
- Both `epic-bruson-ch` and `ikon-grouse-mountain` published fresh 30-minute `v5` editions with `r2Mirrored: true`, and hourly R2 `--backfill --offload` continued cleanly (`80.1%` archive compression savings).

The frontend and reporting backend deploy independently. On the backend host, run Node 24 and `pnpm feedback:serve` with `NODE_ENV=production`, `ALPINE_REPORT_MODE=heavenly-beta`, `ALPINE_FEEDBACK_HOST=0.0.0.0`, and the host's `PORT`. The beta service needs `ALPINE_BETA_DATABASE_URL` for the restricted Neon role and `ALPINE_BETA_INVITE_HASHES` for the invite checks. Configure the Google and session settings below on that host. The service accepts reporting and authentication requests in this mode. The Vercel publisher continues the existing weather and scheduled work.

For a frontend release, set `ALPINE_REPORT_BACKEND_ORIGIN` to the backend's public HTTPS origin when running `pnpm build:beta /path/to/new-staging-directory`. The build produces the simulator, weather handler, private publisher, and same-origin rewrites to the external backend. The browser accesses the callback and session through the app hostname. The Vercel weather and publisher functions retain their existing database configuration. Share each owner's private beta code with its intended tester. The local code file is `~/.alpine-ski-sim/heavenly-beta-invites.txt`.

The Vercel deployment uses the `agkee` team’s `snow-on-the-slopes-api` project for reporting and `snow-on-the-slopes` for the public site. To release the API, run `pnpm build:report-backend /path/to/fresh-api-stage` and deploy that stage with `vercel deploy --prebuilt --prod --project snow-on-the-slopes-api --scope agkee --cwd /path/to/fresh-api-stage`. Configure the Google credentials, production session key, app origin, restricted Neon URL and invite hashes in that project's Production environment. The API has no scheduled publisher. Its public session endpoint should report `enabled: true` and `authenticated: false` for a signed-out browser.

Build the site with `ALPINE_REPORT_BACKEND_ORIGIN=https://snow-on-the-slopes-api.vercel.app pnpm build:beta /path/to/fresh-site-stage`. Deploy with `--prebuilt --prod --skip-domain` to the frontend project, verify the staged session and forecast routes, then promote the deployment to the existing public domain. Check that a cancelled Google sign-in returns to the selected resort and that signed-out report submissions return HTTP 401.

The endpoint accepts one vote per invitation, trail, local date and hour. It verifies that the trail-hour has an earlier forecast in the beta archive. The daily validator scores accepted reports through the existing Neon tables. Run `pnpm validate:heavenly-beta` to verify forecast immutability, invite handling and a matched test report in an isolated schema.

The host-local `~/.alpine-ski-sim/heavenly-cloud.enabled` marker hands Heavenly capture to the cloud publisher while the local publisher continues its other work. If rolling back the beta, disable the Vercel schedule, restore the previous demo deployment, and remove the local handoff marker so the local scheduler resumes Heavenly capture. Keep the already issued forecast records and any accepted reports.

### Google sign-in for trail reports

Browsing and planning are public. From **Day plan → Report trail conditions**, Google redirects the rider back to the selected resort. The Node backend exchanges the authorization code with Google, checks the signed ID token and verified email, and issues an encrypted HttpOnly session cookie valid for eight hours. A page reload restores the session. The cookie is host-only, uses SameSite=Lax, and is Secure on HTTPS. Reporting and sign-out require the app origin. The backend never sends Google tokens or the client secret to the browser.

1. In **Google Auth Platform → Clients**, create a **Web application** client. Under **Authorized redirect URIs**, register `http://localhost:5189/api/auth/google/callback` for development and `https://snow-on-the-slopes.vercel.app/api/auth/google/callback` for the current production frontend. The public frontend proxies these exact paths to the separate backend.
2. Set the following in the backend's private `server/.env` locally, or the backend host's secret settings in production. Generate an independent session key for each environment with `openssl rand -hex 32`. Preserve it across restarts and share it among replicas. Rotating it signs users out.

   ```dotenv
   GOOGLE_CLIENT_ID=your-web-client-id.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=your-google-client-secret
   ALPINE_SESSION_SECRET=your-generated-session-key
   ALPINE_APP_ORIGIN=http://localhost:5189
   ```

3. Set production `ALPINE_APP_ORIGIN=https://snow-on-the-slopes.vercel.app`. The callback is always this origin plus `/api/auth/google/callback`. Store credentials only on the backend.
4. Locally, run `pnpm dev:stop` followed by `pnpm dev:detach` after changing the backend environment. The frontend listens on 5189 and proxies API and forecast requests to the independent Node process on 5191. Verify both processes with `pnpm dev:status`. In a fresh report panel, sign in, check that a refresh keeps the account signed in, then sign out. Use an isolated feedback store to exercise actual report submissions.

`GET /api/report-auth` returns configuration availability, sign-in state and session expiry. The backend validates OAuth state, PKCE, the ID token nonce, Google signature, issuer, audience and expiry before accepting the identity. The reports table stores neither OAuth credentials nor email addresses. [Google OpenID Connect flow](https://developers.google.com/identity/openid-connect/openid-connect) · [Google web server flow](https://developers.google.com/identity/protocols/oauth2/web-server)

### Heavenly field trial

Share one of the existing private invite codes with each willing tester. Start with a few testers across multiple actual ski days. Ask for the conditions they personally observed on the named trail and hour. Reports on the same trail before and after it softens are especially useful when both hours are covered.

> I’m testing trail forecasts for Heavenly. After you ski a named trail, open [Snow on the Slopes](https://snow-on-the-slopes.vercel.app/?resort=heavenly-tahoe) and choose **Day plan → Report trail conditions**. Sign in with Google, then pick the trail, the date and hour you skied in Heavenly local time, and the surface you actually found. Use your private beta code **[invite code]**. If you revisit the same trail after the surface changes, submit that later hour too.

Run `pnpm validate:heavenly-trial --from 2026-11-25 --days 3` for the initial window, or choose a later start date as skiers take part. The report counts completed 15-minute checkpoints from 08:00 to 16:00 resort time, using the same forecast freshness and lift-status rules as the public day plan. It reports stale or missing forecasts and unverified lift status separately. Forecast availability is sampled at each checkpoint, so short gaps between checkpoints can be missed.

Each unknown lift checkpoint has a reason. The edition may be missing, omit an operator observation, contain an expired or inapplicable observation, or report only a schedule or an unconfirmed primary lift. A missing observation in an archived edition cannot establish what the operator reported at the time.

The daily report gives aggregate scores. For a private investigation, add `--comparisons` to see the majority firsthand observation for each matched trail and hour alongside the forecast and weather baseline archived before that hour. Each comparison includes the trail name, resort-local date and hour, and forecast issuance time. Tied or missing observations produce no comparison. Review agreement, missed firm conditions and softening intervals over several actual ski days before expanding the beta.

## Running the publisher

Use Node 24 and run `pnpm forecasts:publish` to populate the files once. The detached development server and the production feedback service schedule publication at startup and every 60 minutes (`LOCAL_FORECAST_PUBLISHER_MINUTES = 60`), keeping the Mac well under Open-Meteo's `10,000`-unit/day free IP limit even with multi-variable weighting (`~1,850–2,050` locations / `~5,500–6,200` weighted units/day) while preserving hourly daytime capture for all 55 scheduled resorts and 30-minute Bruson/Grouse public publishing (`PUBLIC_FORECAST_REFRESH_MINUTES = 30`). On the Mac, station collection runs every 30 minutes. One skier-feedback batch runs at 00:15 Pacific for completed ski dates. The scheduler checks for a missed batch at startup. Set `ALPINE_SCHEDULE=0` on read-only replicas or when scheduling the publisher and feedback maintenance externally. Keep one scheduler with access to the persistent forecast volume and the feedback database. An exclusive process lock on the forecast volume skips overlapping refreshes.

From 05:00 through 17:59 resort time, each mapped resort gets a fresh hourly outlook + current observation on every 60-minute publisher cycle (`hourlyFetchedAtMs` records the outlook receipt; a changed grid triggers a full lookup). Heavenly keeps its full quarter-hourly request on Vercel cloud cron for the field trial. When Cloudflare R2 archive auth is unavailable on the Mac, `scripts/publish-public-mapped.mjs` validates each Bruson/Grouse edition locally, publishes it directly to Neon (`public_mapped_forecasts`) with `r2Mirrored: false`, and leaves immutable `.json.br` files untouched on disk for later R2 backfill.

Other mapped resorts refresh once per four-hour UTC window outside those daytime hours. A missing edition stays eligible for recovery. The app's freshness checks still apply overnight. Forecast-only destinations refresh every twelve hours (`DIRECTORY_WEATHER_REFRESH_HOURS = 12`, two refreshes/day). The publisher stores input series and the provider's retry deadline in a private SQLite cache on the Mac. An HTTP 429 pauses upstream requests until the provider allows a retry, including across restarts. Previously issued forecasts retain their timestamps.

Run `pnpm forecasts:usage` on the publishing Mac to see seven UTC dates of the publisher’s upstream HTTP requests, requested locations and HTTP 429 responses, grouped by full hourly, current-only and directory weather. The report also shows the latest allowance, remaining balance, observation time and reset for each window the provider returned in response headers. A cached or locally deferred request consumes no upstream call. The provider’s balance also reflects independent jobs sharing the endpoint. A multi-location request can consume multiple units of the provider’s allowance. [Open-Meteo usage accounting](https://open-meteo.com/en/pricing)

### Low-quota Mac cadence checkpoint · December 6–8, 2026

Measured Mac Open-Meteo usage across the `30`-min / `6`-h cadence (`ece35dd`) vs. the updated `60`-min / `12`-h cadence:

| UTC Date | Cadence | Requests | Locations (`current` / `directory` / `hourly`) | `rate_limited` | Notes |
| --- | --- | ---: | ---: | ---: | --- |
| `2026-11-30` → `2026-12-02` (3 full days) | 15-min / 3-h | `1,490–1,526` | `7,990–8,252` (`~4,280` / `~1,856` / `~2,080`) | `0` | Borderline against `10,000` weighted units/day |
| `2026-12-03` → `2026-12-05` (3 days) | 15-min / 3-h | `770–1,231` | `4,516–6,782` (truncated at `429`) | `1` / day | Hit `HTTP 429` (`remaining: 0 / 10,000`) each day |
| `2026-12-06` (full 24h) | 30-min / 6-h | `630` | `3,594` (`1,188` / `928` / `1,478`) | `1` | Still hit `10,000` weighted units late UTC day due to Open-Meteo `~3×` multi-variable weighting |
| `2026-12-07` (full 24h) | 30-min / 6-h | `569` | `3,338` (`966` / `928` / `1,444`) | `2` | Hit `HTTP 429` at `20:22:48Z` (`~3.6 h` before UTC reset) |
| **`2026-12-08` (through `14:55Z`, ~15h UTC)** | **60-min / 12-h** | **`312`** | **`1,678` (`286` / `464` / `928`)** | **`0`** | Live checkpoint: `0` rate limits (`remaining: 495 / 600` per-minute at `14:55:43Z`), tracking cleanly below `10,000` weighted units/day; verify full 24h at `2026-12-09T00:00Z` |
| **`2026-12-08+` (24h target)** | **60-min / 12-h** | **~`360`** | **`~1,850–2,050` (`~0` / `464` / `~1,450`)** | **`0` target** | Eliminates `:30` non-public `current` polls and halves directory polling (`~5,500–6,200` weighted units/day, `>35%` headroom below `10,000`) |

- **Zero Open-Meteo quota impact from night-skiing operator polling:** Extending `fetchResortOperations` and `recordOperationsStatus` to each night-skiing resort's `pollUntilHour` only calls resort operator status endpoints during existing `publish-forecasts.mjs` passes; `publish-forecasts.mjs` keeps `afterHours: hour < 5 || hour >= 18` unchanged for Open-Meteo (`0` extra weather calls).
- **Live operator coverage table:** `operator_status_coverage` in `~/.alpine-ski-sim/validation/daily/coverage.sqlite` began logging automatically at `2026-12-06T10:07Z`.
- **R2 S3 mirroring restored + Neon-direct fallback verified:** On `2026-12-08`, after restoring S3 credentials on the Mac, `publish-public-mapped.mjs` resumed mirroring verified `v5` editions for both `epic-bruson-ch` and `ikon-grouse-mountain` with `r2Mirrored: true` (`pointer: "unchanged"` / `"written"`), while keeping the Neon-direct fallback (`r2Mirrored: false`) ready whenever R2 credentials are unavailable.


Set `ALPINE_FORECAST_DIR` to the persistent publication directory. The default is `~/.alpine-ski-sim/public-forecasts`. The publisher and feedback service share the [configured feedback database](./conditions-validation.md#receiving-reports). Set `OPEN_METEO_API_KEY` on the publisher for a commercial weather account. Directory weather is fetched in batches of up to 20 destinations every three hours. Modeled resorts use regional batches and configured snow stations. Normal page loads only read publications. A failed or incomplete upstream response leaves the previous file in place and the client checks its timestamps.

## Replaying the forecast archive

The local publisher saves each new revision once as `<revision>.json.br` using Brotli quality 4. It writes the complete edition before updating the small set of frequently read `latest.json` files. The same immutable HTTP URL serves the original JSON bytes for both old and new editions. Forecast issuance times, revision IDs and validation references survive compression. Directory weather still replaces its latest file on each refresh.

On November 27, a read-only comparison compressed and restored 5,582 local forecast editions byte for byte. The JSON payloads occupied 193.17 MB. Individual gzip copies occupied 40.46 MB and individual Brotli copies occupied 36.76 MB. These figures measure payload bytes before filesystem overhead. The benchmark left the original archive in place. The Neon beta and R2 mirror use gzip.

Run `pnpm forecasts:mirror-r2` to gzip the modeled-resort editions and verify exact recovery in memory. Use `--source /path/to/snapshot --verify-retry` to replay a fixed copy twice and confirm zero write attempts on the second pass. The result includes original and compressed edition bytes and the number of storage calls. Reports, station data, directory weather, and pilot summaries are outside the archive.

### Private R2 storage

Use a private R2 Standard bucket in the default jurisdiction. Keep both its public development URL and custom domains disabled. Browsers read historical editions from the app's existing origin.

The local publication host can use its signed-in Wrangler CLI. Set `ALPINE_R2_ACCOUNT_ID`, `ALPINE_R2_BUCKET` and `ALPINE_R2_WRANGLER_DIR` in the ignored `server/.env`. The last value is the absolute path of a local tools directory containing Wrangler as an npm dependency. This host uses `~/.alpine-ski-sim/r2-tools` with Wrangler 4.168.0. Run that installation's `wrangler whoami` to check login or `wrangler login` to renew it. Each session connects a single remote R2 binding. The service uses conditional writes and the same object keys, metadata and checksums as the S3 client. Large new content-addressed map blobs upload in 8 MiB parts. [Cloudflare remote bindings](https://developers.cloudflare.com/changelog/post/2025-09-16-remote-bindings-ga/)

On a hosted origin use the account ID, bucket and the two S3 credentials from `server/.env.example`. Set an Object Read & Write key on the publisher and an Object Read key on a read-only origin, each scoped to this bucket. [Cloudflare R2 credentials](https://developers.cloudflare.com/r2/api/tokens/)

**Source maps** share a single dated OpenSkiData snapshot across resorts. The map archive accepts the importer's `snapshot.json`, `areas.geojson`, `lifts.geojson` and `runs.geojson`. It compresses one export at a time, keys it by its original SHA-256, and streams it back to check its length and digest. A dated manifest becomes available after all three pass. Different dates can reference identical files. Conflicting pins for one date stop the job.

```sh
pnpm maps:archive-r2 --snapshot /path/to/map-snapshot
pnpm maps:archive-r2 --cloud --snapshot /path/to/map-snapshot
pnpm maps:archive-r2 --cloud --restore 2026-11-23 --output /path/to/new-map-snapshot
```

The first command rehearses locally and removes its scratch directory. The restore command produces the three original GeoJSON files and map provenance for `pnpm resort:import` in a fresh directory. Operator, catalog and terrain inputs can be supplied separately when required for an import. Once a real bucket restore verifies, the corresponding raw downloads can be retired. Each resort's playable map still ships with the web app.

**Forecast history** supports the old JSON and newer Brotli files. Run the smoke test first, then backfill the full local history. Both leave local files in place.

```sh
pnpm forecasts:mirror-r2 --cloud
pnpm forecasts:mirror-r2 --cloud --backfill
```

The smoke test selects up to 100 recent editions. Both commands use immutable keys below `forecast-archive/v1/` and verify recovered bytes before advancing a latest copy. The origin first serves its local edition. On a miss it reads the private object, verifies the resort, revision, timestamp and checksum, and returns the JSON at the original URL. Missing editions return 404. A storage or integrity failure returns 503 with caching disabled. The hosted Heavenly reader checks its issued Neon editions first. Its field-trial records remain in Neon.

**Freeing disk space** requires the running publication origin to use the same bucket and forecast directory. Restart that backend after setting its credentials. Run `pnpm forecasts:mirror-r2 --cloud --backfill --offload` for one pass, or enable `ALPINE_R2_OFFLOAD=1` on its scheduler for an hourly pass. For each older edition, the job checks the R2 bytes and then makes the running origin serve that revision from R2 over loopback while the local edition is still available. A short-lived token on the shared volume authenticates this check. The job compares the HTTP response and the local file before releasing disk space. The current edition for each resort stays on disk. Interrupted jobs resume with the remaining files. Reported storage request counts cover the mirror process and exclude the origin verification reads and transport retries. Keep the R2 reader configured while any historical edition exists only in the bucket.

## Production routing

1. Serve the Vite build from your existing static host.
2. Run `pnpm feedback:serve` on a persistent host. Reverse-proxy `/api/report-auth`, `/api/auth/google/start`, `/api/auth/google/callback` and `/api/trail-reports` to that service. Use a private feedback database volume and keep report responses uncached.
3. Route public reads for `/forecasts/*` and `/api/forecast-pilot` through a CDN. The included Cloudflare Worker accepts `FORECAST_ORIGIN`, the HTTPS origin of the Node service on a different hostname. Point those two routes on the app hostname at the Worker. Requests use the canonical path and carry no visitor cookies to the origin. The backend handles upstream requests. The scheduled cohort refreshes in batches, and additional mapped areas share a rate-limited on-demand weather cache where those routes are enabled.
4. Latest forecasts, destination weather and pilot summaries have a 60-second CDN TTL. An archived forecast at `/forecasts/<resort-id>/<revision>.json` is immutable. The publisher writes the archive before atomically replacing `latest.json`. If mirroring to an object store, upload archives before latest files and serve only the public JSON. Keep the local publisher lock private.
5. Before launching at peak traffic, measure CDN hit rate, origin requests, p95 response time, publication age and provider errors. Include a cold-cache first-chair burst and a provider outage. Keep sufficient archive storage for the validation period. The 100,000-user target still requires a production CDN load test.

## Adding resorts

The 2026/27 directory and playable resort registrations come from the same [standard resort importer](resort-onboarding.md). The importer validates the manifest and generates the records used by the picker and forecast publisher. Large partnerships can have multiple rows. Each weather card gives a point forecast at the displayed location and elevation. Pass membership directs visitors to the official terms for dates, tiers and access restrictions.

Use a point-forecast manifest for a verified location. Add a mapped-area binding and validated terrain to provide on-demand trail predictions, or use the curated playable import for a scheduled resort. The curated manifest specifies base and summit points, local time zone and map source. Its import report identifies any configured operator feed and the inventory available at capture. For either path, station comparisons and dated rider reports establish what can be validated. The public live beta covers Heavenly.

Membership sources include the [Ikon destination directory](https://www.ikonpass.com/en/destinations), [Epic regions](https://www.epicpass.com/regions.aspx), [Epic partners](https://www.epicpass.com/regions/partner-resorts.aspx), [European access](https://www.epicpass.com/regions/europe.aspx) and [Hakuba Valley](https://www.epicpass.com/regions/japan/hakuba-valley.aspx). Directory review date is November 23, 2026.

Ikon locations are destination map points from its official directory. Epic rows with `geoNamesId` use the named village point from [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Rows with `mapId` use the selected OpenSkiStats ski area. Those mountain coordinates and place data are from [OpenSkiStats](https://openskistats.org/data/ski-areas.json), based on OpenSkiMap and © OpenStreetMap contributors, under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The derived geographic catalog is available under the same license. Weather forecasts come from [Open-Meteo](https://open-meteo.com/).

### On-demand forecasts for mapped slopes

On the local service, opening a mapped resort requests its own base and summit forecast. Visitors share one published edition for 20 minutes. Concurrent requests for the same resort use one computation. Up to three new resort forecasts can run at once. The Mac records a separate ceiling of 240 on-demand attempts per UTC day and preserves at least 15% of the latest reported provider window before admitting another attempt. The provider’s retry deadline also applies. During an outage the app can show the last edition with its original issue time, or display a weather preset if no edition is available.

The 55 scheduled resorts keep their existing publication cadence. Mapped forecasts use the same snow engine, edition format, archive and future-hour feedback matching. A group’s point forecast is separate from the alpine forecast for the member a skier selects. Live lift status requires an operator feed. The public Heavenly beta has its own release scope.

### December 9–15, 2026 live rollout, quota & scheduler audit

Following the December 11 live rollout across all mapped resorts (`1876d1c`), a read-only audit on **December 15, 2026 (`17:15Z`)** inspected Neon `public_mapped_forecasts`, the Mac scheduler, and 7 days of UTC Open-Meteo usage:

- **Neon `public_mapped_forecasts` footprint:** `56` resorts (`56 × 48 = 2,688` hourly slots), **`25 MB`** total database size (`17.54 MB` compressed payload, `< 5%` of the 512 MB Neon Free tier).
- **Root-caused 49/56 staleness race (`server/forecast-schedule.mjs`):** `publish-forecasts.mjs` and `publish-public-mapped.mjs` previously launched simultaneously on parallel 60-minute `setInterval` timers, causing `publish-public-mapped.mjs` to mirror the prior hour's `latest.json` for resorts #1–49 before `publish-forecasts.mjs` finished its 15–20 s write pass (leaving them up to ~120 min old vs. the 75-minute `Stale weather` threshold). Fixed by chaining `publish-public-mapped.mjs` to launch immediately after `publish-forecasts.mjs` exits (`createChainedRunner` in `server/forecast-schedule.mjs`), eliminating the race permanently.
- **Open-Meteo daily usage (`2026-12-09`–`2026-12-15` UTC):** Steady-state usage stabilized at **`2,240–2,374` locations/day** once `current` calls dropped to `0` on Dec 12+:

| UTC date | Requests | Locations | Rate limits | Notes |
| --- | ---: | ---: | ---: | --- |
| `2026-12-09` | 546 | 2,556 | 3 | Pre-cleanup `current` calls still active |
| `2026-12-10` | 507 | 2,470 | 0 | Healthy |
| `2026-12-11` | 512 | 2,540 | 0 | Live rollout day (`1876d1c`) |
| `2026-12-12` | 455 | 2,358 | 0 | `current` calls dropped to `0` |
| `2026-12-13` | 459 | 2,374 | 0 | Steady state |
| `2026-12-14` | 427 | 2,240 | 1 | Single transient RL at `22:55Z` |
| `2026-12-15` (full 24h) | 461 | 2,378 | 0 | Full 24h post-chained-publish close (`24` dir + `437` hrly) |
| `2026-12-16` (full 24h) | 459 | 2,374 | 0 | Full 24h steady state (`24` dir + `435` hrly, `0` RL) |
| `2026-12-17` (full 24h) | 456 | 2,388 | 1 | `17` current (`80` from Mac restart) + `24` dir + `415` hrly; 1 transient RL at `23:45Z` |
| `2026-12-18` (partial, `08:11Z`) | 101 | 414 | 0 | Active-hours Europe/Japan feeds `26m` old (`0` stale); overnight US West on 4h `afterHours` cache (`206m`) |
| `2026-12-18` (partial, `14:23Z`) | 235 | 1,168 | 0 | `43/43` station polls `poll-complete` (`0` errors after `06f4f8b` AWDB pacing/headers); aligned `publicForecastCadence.ts` / `forecastTrust.ts` / `publishedWeather.ts` / `publish-public-mapped.mjs` with the 4-hour overnight `afterHours` (`hour < 5 \|\| hour >= 18`) cadence for scheduled non-pilot resorts (`255 min` max age / `4 h` max lag overnight; strict `75 min` / `1 h` during `05:00–17:59` ski hours, for on-demand mapped resorts, and `20 min` for `heavenly-tahoe`) |
| `2027-01-01` (full 24h) | 462 | 2,220 | 0 | `12` dir + `450` hrly (`0` RL since `2026-12-29`); all `56/56` live public forecast routes returned `200 OK` (`14 min` age across cohort). Hardened `betaWeatherHandler` (pooled Neon read connection, canonical `308` query stripping, `ETag`/`If-None-Match` `304`) and upgraded both handlers to `public, max-age=30, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600`. Rehearsal (`scripts/rehearse-delivery-load.mjs`, 57 routes, 855 requests): `684/684` burst OK collapsed to `57` origin hits, `57/57` SWR + `304`, `57/57` `stale-if-error` uptime during simulated DB outage, single-cycle recovery (`p95 22.5 ms`). |
