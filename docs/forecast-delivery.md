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

The same public URL serves the Heavenly live beta. Other resorts use weather presets. Vercel's private `heavenly-publish` function runs every 15 minutes from 05:00 through 18:59 Pacific. The scheduler may delay each run within its timing window. The function fetches Heavenly's two weather points, uses the shared snow model, and commits the immutable compressed forecast and first eligible trail-hours together in Neon. Public reads cache the latest edition for a short time. The app labels stale forecasts and shows when the forecast was published and whether current lift status can be verified. [Vercel Schedules limits](https://vercel.com/docs/schedules/limits)

Run `pnpm build:beta /path/to/new-staging-directory` to build the public assets, two request handlers and private publisher for Vercel. Deploy that stage with the same prebuilt production command used for the demo. The production project uses server-only `ALPINE_BETA_DATABASE_URL` for the restricted Neon role and `ALPINE_BETA_INVITE_HASHES` for the SHA-256 hashes of the invite codes. Raw codes are in the owner's private `~/.alpine-ski-sim/heavenly-beta-invites.txt`. Share one code per tester through a private channel. Testers enter the code in **Day plan → Report trail conditions** after skiing a covered Heavenly trail.

The endpoint accepts one vote per invitation, trail, local date and hour. It verifies that the trail-hour has an earlier forecast in the beta archive. The daily validator scores accepted reports through the existing Neon tables. Run `pnpm validate:heavenly-beta` to verify forecast immutability, invite handling and a matched test report in an isolated schema.

The host-local `~/.alpine-ski-sim/heavenly-cloud.enabled` marker hands Heavenly capture to the cloud publisher while the local publisher continues its other work. If rolling back the beta, disable the Vercel schedule, restore the previous demo deployment, and remove the local handoff marker so the local scheduler resumes Heavenly capture. Keep the already issued forecast records and any accepted reports.

### Heavenly field trial

Share one of the existing private invite codes with each willing tester. Start with a few testers across multiple actual ski days. Ask for the conditions they personally observed on the named trail and hour. Reports on the same trail before and after it softens are especially useful when both hours are covered.

> I’m testing trail forecasts for Heavenly. After you ski a named trail, open [Snow on the Slopes](https://snow-on-the-slopes.vercel.app/?resort=heavenly-tahoe) and choose **Day plan → Report trail conditions**. Pick the trail, the date and hour you skied in Heavenly local time, and the surface you actually found. Use your private beta code **[invite code]**. If you revisit the same trail after the surface changes, submit that later hour too.

Run `pnpm validate:heavenly-trial --from 2026-11-25 --days 3` for the initial window, or choose a later start date as skiers take part. The report counts completed 15-minute checkpoints from 08:00 to 16:00 resort time, using the same forecast freshness and lift-status rules as the public day plan. It reports stale or missing forecasts and unverified lift status separately. Forecast availability is sampled at each checkpoint, so short gaps between checkpoints can be missed.

The trial matches reports only against forecasts archived by the Heavenly beta before the observed hour. Record observed dates, model and baseline agreement, missed firm conditions, and softening intervals. An empty sample has no accuracy score. Review the evidence over several actual ski days before expanding the beta.

## Running the publisher

Use Node 24 and run `pnpm forecasts:publish` to populate the files once. The detached development server and the production feedback service schedule publication at startup and every 15 minutes. They also run the existing feedback evaluation every 30 minutes. Set `ALPINE_SCHEDULE=0` on read-only replicas or when scheduling the publisher and feedback maintenance externally. Keep one scheduler with access to the persistent forecast volume and the feedback database. An exclusive process lock on the forecast volume skips overlapping refreshes.

Set `ALPINE_FORECAST_DIR` to the persistent publication directory. The default is `~/.alpine-ski-sim/public-forecasts`. The publisher and feedback service share the [configured feedback database](./conditions-validation.md#receiving-reports). Set `OPEN_METEO_API_KEY` on the publisher for a commercial weather account. Directory weather is fetched in batches of up to 20 destinations every three hours. Modeled resorts use regional batches and configured snow stations. Normal page loads only read publications. A failed or incomplete upstream response leaves the previous file in place and the client checks its timestamps.

## Replaying the forecast archive

Run `pnpm forecasts:mirror-r2` to gzip the modeled-resort editions and verify exact recovery in memory. Use `--source /path/to/snapshot --verify-retry` to replay a fixed copy twice and confirm zero write attempts on the second pass. The result includes original and compressed edition bytes and the number of storage calls. Reports, station data, directory weather, and pilot summaries are outside the archive.

For a smoke test against an approved private R2 Standard bucket, set `ALPINE_R2_ACCOUNT_ID`, `ALPINE_R2_BUCKET`, `ALPINE_R2_ACCESS_KEY_ID` and `ALPINE_R2_SECRET_ACCESS_KEY` using secrets scoped to that bucket. Run `pnpm forecasts:mirror-r2 --cloud`. Each invocation selects at most 100 recent editions and writes under `forecast-archive/v1/`. It verifies each immutable edition before advancing that resort's latest copy with a conditional write. Operation counts exclude transport retries. The local publisher and its archive remain the serving source during the smoke test.

## Production routing

1. Serve the Vite build from your existing static host.
2. Run `pnpm feedback:serve` on a persistent host. Reverse-proxy `/api/trail-reports` to that service for writes. Use a private feedback database volume and keep report responses uncached.
3. Route public reads for `/forecasts/*` and `/api/forecast-pilot` through a CDN. The included Cloudflare Worker accepts `FORECAST_ORIGIN`, the HTTPS origin of the Node service on a different hostname. Point those two routes on the app hostname at the Worker. Requests use the canonical path and carry no visitor cookies to the origin. Only the scheduler contacts upstream weather and station services.
4. Latest forecasts, destination weather and pilot summaries have a 60-second CDN TTL. An archived forecast at `/forecasts/<resort-id>/<revision>.json` is immutable. The publisher writes the archive before atomically replacing `latest.json`. If mirroring to an object store, upload archives before latest files and serve only the public JSON. Keep the local publisher lock private.
5. Before launching at peak traffic, measure CDN hit rate, origin requests, p95 response time, publication age and provider errors. Include a cold-cache first-chair burst and a provider outage. Keep sufficient archive storage for the validation period. The 100,000-user target still requires a production CDN load test.

## Adding resorts

The 2026/27 directory and playable resort registrations come from the same [standard resort importer](resort-onboarding.md). The importer validates the manifest and generates the records used by the picker and forecast publisher. Large partnerships can have multiple rows. Each weather card gives a point forecast at the displayed location and elevation. Pass membership directs visitors to the official terms for dates, tiers and access restrictions.

Use a forecast-only manifest for a verified point location and a playable manifest for trail predictions. A playable manifest specifies the simulation's base and summit points, local time zone and map source. Add station comparisons and evaluate dated rider reports before claiming validated accuracy. Official operations observations currently cover the Heavenly pilot.

Membership sources include the [Ikon destination directory](https://www.ikonpass.com/en/destinations), [Epic regions](https://www.epicpass.com/regions.aspx), [Epic partners](https://www.epicpass.com/regions/partner-resorts.aspx), [European access](https://www.epicpass.com/regions/europe.aspx) and [Hakuba Valley](https://www.epicpass.com/regions/japan/hakuba-valley.aspx). Directory review date is November 23, 2026.

Ikon locations are destination map points from its official directory. Epic rows with `geoNamesId` use the named village point from [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Rows with `mapId` use the selected OpenSkiStats ski area. Those mountain coordinates and place data are from [OpenSkiStats](https://openskistats.org/data/ski-areas.json), based on OpenSkiMap and © OpenStreetMap contributors, under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The derived geographic catalog is available under the same license. Weather forecasts come from [Open-Meteo](https://open-meteo.com/).
