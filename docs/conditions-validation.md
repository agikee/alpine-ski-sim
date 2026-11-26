# Conditions validation

Run the Heavenly replay offline with Node 22.18 or later.

```sh
pnpm validate:conditions --output /tmp/heavenly-validation.json.gz
```

The repository includes one dataset for each of the five resorts with a configured snow station. Each covers every day from December 1 through April 30 for the winters of 2021–22 through 2025–26. The first four winters form the calibration set. The 2025–26 winter was reserved for the final comparison. The terminal shows sample counts, mean absolute error, signed bias (simulation minus observation), and baseline error. The JSON adds every paired row, source and location, and breakdowns by season and weather regime. An output path ending in `.gz` compresses the report.

The replay uses Open-Meteo historical reanalysis. Hourly USDA observations are joined in UTC. The station reports in fixed Pacific Standard Time and the simulator uses resort-local clock time, including daylight saving time. Each replay may initialize the 08:00 snowpack from the 07:00 station depth, allowing an hour for reporting. Only later station readings are used to score it. Pass `--weather-only` to withhold the station depth from initialization, or `--split calibration` to run only the earlier winters while tuning. [USDA station metadata](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=518) · [USDA time convention](https://www.nrcs.usda.gov/wps/portal/wcc/%21ut/p/z0/04_Sj9CPykssy0xPLMnMz0vMAfIjo8ziLSycTQz9DJ19vI0MnI30C7IdFQHGjjnj/) · [Open-Meteo historical data](https://open-meteo.com/en/docs/historical-weather-api)

| Check | Model estimate | Baseline |
| --- | --- | --- |
| Air temperature | Base-to-summit temperature at the station elevation | Open-Meteo at the station coordinates and elevation |
| Snow depth | Interpolated resort snow depth at the station elevation | Measured station depth at 07:00 carried forward |
| Change in snow depth since opening | Change in the model depth estimate after 08:00 | Zero change |
| Trail surface | Surface sampled at the reported point on the named trail | Simple temperature, snowfall, and morning grooming rule |

Every resort starts its live simulation with modeled base and summit snow depths at 08:00 local time. When a configured station has an eligible reading at or before opening, the simulator adjusts both depths by the difference at the station’s elevation, with a floor of zero. When the reading is missing or more than 12 hours old, the simulator uses weather data alone. Opening depth already includes fresh snow on the ground. The previous 24 hours of snowfall inform the surface character. [NWS measurement definitions](https://www.weather.gov/gsp/snow) · [Open-Meteo hourly snowfall definition](https://open-meteo.com/en/docs)

The station comparisons use resort elevation as a spatial proxy. The depth and depth-change rows help distinguish opening snowpack error from intraday evolution. A separate forecast-as-issued replay is needed to evaluate live prediction accuracy. Trail-surface validation requires dated observations on the modeled runs. [Open-Meteo forecast run archives](https://open-meteo.com/en/docs/single-runs-api)

## Held-out snow-depth results

Mean absolute error in centimeters for 09:00–16:00 local time during winter 2025–26. Each row uses the same 07:00 reading, weather inputs, and later observations for each method. The final column carries the 07:00 reading forward through the day. The regional stations can be some distance from the ski area.

| Resort | Station observations | Former opening rule | Station anchor with physics | Station anchor with blended trend | Morning reading carried forward |
| --- | ---: | ---: | ---: | ---: | ---: |
| Heavenly | 1,207 | 4.81 | 1.78 | 1.61 | 1.72 |
| Palisades Tahoe | 1,205 | 3.46 | 2.31 | 1.96 | 2.17 |
| Kirkwood | 1,208 | 23.81 | 1.80 | 1.61 | 2.55 |
| Northstar | 1,059 | 14.84 | 1.36 | 1.20 | 1.68 |
| Mammoth | 1,208 | 12.04 | 2.56 | 2.06 | 1.57 |
| All five stations | 5,887 | 11.72 | 1.98 | 1.70 | 1.95 |

The shared engine retains the observed opening anchor. When it has complete base and summit depth forecasts, it averages each simulated depth increment with the weather model's increment at the same elevation. A sweep on the four calibration winters compared physics, weather-model change, and persistence in quarter-weight steps. The equal blend had the lowest pooled absolute error on the matched calibration sample. Applying the full engine to all scored calibration rows reduced mean absolute error from 3.08 to 3.02 cm. The 2025–26 comparison uses the same later observations as the previous release. Additional ski seasons will provide a prospective check.

The opening trail surface uses the prior 24 hours of hourly rain, air temperature and snowfall at the base and summit when available. Liquid water can refreeze into a crust and subsequent snow can bury it. Matched observations on the named trail are needed to measure the accuracy of those surface labels.

In the earlier opening-rule comparison, with the morning station reading withheld from both methods (`--weather-only`), error decreased at Heavenly, Kirkwood, and Northstar. It increased from 41.36 to 41.57 cm at Palisades and from 36.79 to 38.23 cm at Mammoth. June Mountain, Whistler, Cypress, Niseko, and Rusutsu use the shared method with weather data alone. A station comparison for those resorts requires a suitable local observation source.

To reproduce a station comparison, select its dataset and run the alternatives. Use `palisades-tahoe`, `northstar-tahoe`, or `mammoth-ca` in place of `kirkwood-tahoe` for the other sites. For Heavenly, omit `--dataset`.

```sh
dataset=tests/fixtures/kirkwood-tahoe-conditions.json.gz
pnpm validate:conditions --dataset "$dataset" --split holdout
pnpm validate:conditions --dataset "$dataset" --split holdout --physics-depth-only
pnpm validate:conditions --dataset "$dataset" --split holdout --previous-snowpack
```

To download the five winters again for that resort, run `pnpm fetch:validation --resort kirkwood-tahoe --output /tmp/kirkwood-conditions.json.gz`.

## Shared freeze–thaw update

Dated forecasts and historical replays now use the forecast date and the resort's local UTC offset to compute sun position and terrain shading. The previous engine used one representative day for each season preset. For example, at noon on April 18, 2026, the new model places the sun at 47.8° elevation and 153.4° azimuth at Whistler. The former March preset used 39.9° and 176.1°. The same dated solar calculation applies to every resort. [NOAA solar-position equations](https://gml.noaa.gov/grad/solcalc/solareqns.PDF)

The opening model retains part of the prior hours' cooling even when air temperature rises by first chair. During the day, meltwater determines whether the surface is in the corn or slush range. With little meltwater, dry ice and crust can persist in above-freezing air. Modeled ice softens when the surface actually melts. The cold-content estimate is a temperature-based approximation. [Snowpack cold-content field study](https://tc.copernicus.org/articles/12/1595/2018/) · [Corn snow and the melt–freeze cycle](https://avalanche.org/avalanche-encyclopedia/snowpack/snow-metamorphism/melt-freeze-processes/corn-snow/)

### Trail-surface results

Reproduce this check offline with `pnpm validate:surfaces`. The benchmark uses the trail forecast that powers the planner. It evaluates every hourly forecast consistent with the report's local time window and counts at most one outcome per report. A time window with conflicting outcomes stays unscored. An optional `--reference` report from an earlier engine restricts the comparison to the same observations for both versions. The JSON includes sources and coverage for every modeled resort.

| Resort and sample | Previous engine | Updated engine | Simple weather rule |
| --- | ---: | ---: | ---: |
| Mammoth, April 30–May 1, 2024 | 0/2 | 1/2 | 0/2 |
| Mammoth, April 17 and May 7, 2026, held out | 0/2 | 0/2 | 0/2 |
| Heavenly, December 4, 2023, inferred afternoon window | Time dependent | Firm throughout | Soft throughout |

The corrected Mammoth case was reported corn on Stump Alley near 10:00. The April 2026 firm case still came back groomed, and the May 2026 corn case still came back wet. The firm case was missed on both splits. These are observations from a single Mammoth skier, and the Heavenly report lacks a clock time. The held-out sample provides no improvement in measured trail-surface accuracy. [Mammoth 2024 report](https://www.firsttracksonline.com/boards/threads/mammoth-ca-april-30-may-1-2024.14976/) · [Mammoth April 2026 report](https://www.firsttracksonline.com/boards/threads/mammoth-april-15-17-2026.15553/) · [Mammoth May 2026 report](https://www.firsttracksonline.com/boards/threads/mammoth-may-5-7-2026.15567/) · [Heavenly report](https://www.firsttracksonline.com/boards/threads/heavenly-ca-and-nv-1-19-24.14866/)

Other resorts lacked a matched named trail, observed surface and usable time. A Whistler account observed crust after a 13:00 Harmony opening, but describes a route to the Kees and Claire hut. The Niseko report describes rain and anticipates later softening without a timed trail observation. Both are useful context for future collection. No local firsthand feedback reports were available when this benchmark ran. [Whistler report](https://www.firsttracksonline.com/boards/threads/whistler-inbounds-and-out-of-bounds-conditions-2025-26.15524/page-2) · [Niseko report](https://www.snowjapan.com/daily-snow-and-weather-reports/niseko-now-12th-march-2022)

The archived as-issued station comparison had one matched ski date each for June, Whistler, Cypress, Niseko and Rusutsu. June matched nine temperature readings, Whistler nine depth and nine temperature readings, Cypress two depth readings, Niseko four temperature readings, and Rusutsu six temperature readings. These were issued under the earlier engine and serve as a starting point for measuring the new version in season.

### Snow-depth regression checks

The five historical replays cover 2021–22 through 2025–26. The table compares mean absolute snow-depth error in centimeters on the same 5,887 held-out readings from 2025–26. Each weather-only run withholds the pre-opening station measurement.

| Resort | Previous with station | Updated with station | Previous weather only | Updated weather only |
| --- | ---: | ---: | ---: | ---: |
| Heavenly | 1.609 | 1.590 | 5.588 | 5.549 |
| Palisades Tahoe | 1.958 | 1.918 | 41.549 | 41.466 |
| Kirkwood | 1.613 | 1.609 | 20.832 | 20.847 |
| Northstar | 1.196 | 1.193 | 14.322 | 14.341 |
| Mammoth | 2.059 | 2.035 | 38.229 | 38.191 |
| All five stations | 1.699 | 1.681 | 24.346 | 24.319 |

Station-initialized error declined slightly at all five resorts. Weather-only error rose by less than 0.02 cm at Kirkwood and Northstar and remains much higher overall. These are station depth comparisons using historical weather reanalysis. They give no direct measurement of trail firmness or softening time.

## Historical skier observations

With permission, use firsthand logs or reports with a specific date, local time, named trail, and surface description. Slopes can export activity tracks for locating and timing a run. A rider's note or a patrol log can supply the surface label. Volunteer CoCoRaHS observations can support snowfall and snow depth checks at the reporting station. Sierra Avalanche Center archives can help identify regional events and ungroomed snow conditions. Use reports from the actual resort trail when scoring that trail. [Slopes export](https://blog.getslopes.com/20-tips-tricks-to-make-the-most-out-of-slopes/) · [CoCoRaHS station data](https://dex.cocorahs.org/) · [Sierra Avalanche Center observations](https://www.sierraavalanchecenter.org/observations)

Save the normalized rows to a local JSON file. Use a de-identified source reference and keep raw tracks and identifying details out of the fixture. `progress` describes the location along the named trail section from 0 at the top to 1 at the bottom. Use `firm` for packed, icy, or crusted snow, `groomed` for recognizable corduroy, `fresh` for fresh powder, `soft` for softened corn, `wet` for slush, and `bumps` when moguls dominate. This example is synthetic.

```json
[
  {
    "resortId": "heavenly-tahoe",
    "trail": "Ridge Run",
    "observedAt": "2025-04-10T12:15:00-07:00",
    "progress": 0.5,
    "surface": "soft",
    "source": "sample-report-01"
  }
]
```

```sh
pnpm validate:conditions --list-trails
pnpm validate:conditions --trail-observations /path/to/reports.json --output /tmp/heavenly-validation.json
```

For reports on other dates, fetch the historical weather first. List each local date once and point the report at the new dataset.

```sh
pnpm fetch:validation 2025-02-11 2025-04-12 --output /tmp/heavenly-extra-days.json
pnpm validate:conditions --dataset /tmp/heavenly-extra-days.json --trail-observations /path/to/reports.json --output /tmp/heavenly-extra-validation.json
```

The report lists observations it cannot match by date, trail, or simulation hour. It summarizes rider agreement and the most common surface misclassifications alongside the underlying records. For a larger sample, collect repeat observations and track agreement between reporters before using labels to tune the model.

## Firsthand feedback and shared trail calibration

In **Day plan → Report trail conditions**, a skier selects the named trail, the resort-local date and hour, and the predominant surface they actually skied. This works at every modeled resort, including when a weather preset is on screen. The submission contains those fields and a random retry key specific to that browser and trail-hour. It requires no account, name, GPS track, or free text. A confirmed retry counts once.

### Receiving reports

The detached development server on port 5189 includes the feedback API. For a public static deployment, run the Node service from the repository on a persistent host and reverse proxy the site's `/api/trail-reports` endpoint to it. The browser always posts to its own origin. The default service listener is `127.0.0.1:5190`. On this host, the service and validator share Neon through `~/.alpine-ski-sim/feedback-postgres.url`. Keep that file private. Run `pnpm --silent feedback:status` to verify the active backend. A separate instance can set `ALPINE_FEEDBACK_PG_URL` with a private Neon connection string, or set `ALPINE_FEEDBACK_DB` to operate on an independent SQLite file.

```sh
ALPINE_FEEDBACK_DB=/var/lib/alpine/feedback.sqlite pnpm feedback:serve
```

While the server runs, a half-hourly job fetches each resort's live weather starting at 06:00 resort time and saves the shared engine’s trail forecast inputs, predicted surface and model version. If the morning capture was missed, it saves only hours that have yet to begin. A failed weather request is retried in the next cycle. Reports without a matching forecast are retained and counted as unmatched. The historical station replays remain available separately.

```sh
pnpm validate:trail-hours --holdout-resort furano-jp
```

The audit matches submissions to forecasts captured before the reported hour began. It compares the issued prediction and a simple temperature, fresh-snow and grooming baseline on shared trail-hours. It reports missed firm surfaces and estimates softening error when firm and corn reports bracket the transition on the same trail. It shows results for the United States, Canada and Japan by resort, including the named holdout and the latest quarter of distinct reported dates. Forecasts archived before the baseline was introduced can still be scored against reports, with their baseline counts shown separately.

For a cross-resort comparison, collect reports on a named modeled trail with the local date, hour and predominant observed surface. A resort-wide snow report or station reading cannot locate a trail’s softening time. The initial local audit had 690 archived trail-hours and zero firsthand submissions.

### Fitting and releasing a calibration

The same job evaluates the accumulated reports. Each resort, trail, date and hour contributes at most one training example. Multiple observations need a strict majority to determine that example's surface. The trainer adjusts the wetness and powder estimates used for trail labels and day-plan scoring. Each scale can be 0.8, 1.0, or 1.2. The bundled model starts with both at 1.0.

Run the following to see matched coverage, skipped disagreements, agreement with the original forecast by model version, and the candidate’s performance against the current model.

```sh
pnpm feedback:train
```

Training and evaluation use disjoint resort-local calendar dates. Fitting needs at least 20 distinct trail-hours across four dates. Evaluation needs ten across two later dates, with at least two observed surface categories on each side. The newest quarter of dates is reserved when enough fresh dates are available. A subsequent release requires new evaluation dates after the current model's validation cutoff.

`pnpm feedback:train --holdout-resort furano-jp` also excludes that resort from fitting and date-based evaluation. Promotion in this mode requires a separate qualifying sample at the named resort and agreement and missed-firm performance at least as good as the current model there.

A candidate must correctly classify more held-out trail-hours, keep the count of missed firm surfaces at or below the current model's count, and preserve or improve accuracy for every represented resort. The result applies to the trail-hours with reports. Sparse resorts and surface types can still be underrepresented.

To promote a passing candidate, run the command below, review the change to `src/sim/surface-calibration.json`, and build and release the app through the usual process. A failed comparison leaves the bundled calibration in place.

```sh
pnpm feedback:train --apply
pnpm build
```

## Live checks of the shared engine

Run `pnpm validate:coverage` for a read-only audit of all playable resorts. It reports the age and version of the latest local forecast, current operator status coverage against named atlas runs and lifts, eligible station metrics, and trail reports matched to forecasts issued before the ride. Use `--cloud-heavenly` with the existing Neon database to read Heavenly's issued beta forecast alongside the other resorts' local publications. An evening snapshot can show fresh forecasts after the operator polling window has closed. Older archive editions have no whole-resort operator coverage field.

`pnpm validate:live` reads the local feedback database and reports each modeled resort separately. The publisher saves the first eligible same-day forecast for each future ski hour from 08:00 through 16:00 local time. It records the engine version, station elevation and publication revision when available. The maintenance job collects independent hourly station measurements every 30 minutes. `pnpm feedback:capture` can also collect observations and save available forecasts on demand.

| Resorts | Observation source | Scored measurements |
| --- | --- | --- |
| Heavenly, Palisades Tahoe, Kirkwood, Northstar, Mammoth | Their configured [USDA SNOTEL stations](https://www.nrcs.usda.gov/programs-initiatives/sswsf-snow-survey-and-water-supply-forecasting-program/snow-and-water-products) | Snow depth and air temperature |
| June Mountain | [Mammoth Pass, California DWR](https://cdec.water.ca.gov/dynamicapp/staMeta?station_id=MHP) | Snow depth and air temperature |
| Whistler Blackcomb | [Callaghan Creek, BC Snow Survey](https://www.env.gov.bc.ca/wsd/data_searches/snow/asws/data/SnowAll/3A20P.csv) | Snow depth and air temperature |
| Cypress Mountain | [Mount Strachan, BC Snow Survey](https://www.env.gov.bc.ca/wsd/data_searches/snow/asws/data/SnowAll/3A30P.csv) | Snow depth |
| Niseko United and Rusutsu | Kutchan and Makkari, respectively, in the [Japan Meteorological Agency station inventory](https://www.jma.go.jp/bosai/amedas/const/amedastable.json) | Air temperature |
| Furano | Furano (174 m), [Japan Meteorological Agency station inventory](https://www.jma.go.jp/bosai/amedas/const/amedastable.json) | Air temperature |
| Zao Onsen | Yamagata (153 m), [Japan Meteorological Agency station inventory](https://www.jma.go.jp/bosai/amedas/const/amedastable.json) | Air temperature collected for context |

Station values are point measurements. The comparison samples the engine at the station elevation. Kutchan and Furano are below the respective modeled bases, so their temperature comparisons use the engine’s elevation gradient. Yamagata sits 627 m below Zao Onsen's modeled base, outside the elevation range the validation scorer accepts. Snow depth requires a station within the modeled elevation range. Recent measurements can be provisional. The collector converts each source clock to the resort’s ski date and keeps exact hourly samples with recognized units. Coastal BC uses UTC−7 year round following its [March 2026 clock change](https://archive.news.gov.bc.ca/releases/news_releases_2024-2028/2026AG0013-000209.htm).

For each resort, engine version and measurement, the report gives issued and matched counts, independent dates, mean absolute error, signed bias (model minus observation), and the unadjusted hourly weather-input error on the same pairs. Missing observations leave the error empty. A positive bias means the engine runs warmer or predicts deeper snow. Review these results and the five-winter replay when changing snowpack or temperature logic.

Trail surfaces use the separate firsthand-report comparison. The report includes agreement by resort and model version. Only those trail labels feed the shared surface-calibration trainer. Lift availability and the quality of day-plan recommendations have their own evaluation below.

### Establishing a crowd baseline

Run `pnpm validate:coverage --visits /path/to/private-visits.json` when aggregate attendance becomes available. Supply a `version: 1` object with an `observations` array. Each row has `resort` (playable resort ID), `date` (resort-local ski date), `uniqueVisitors` (distinct visitors that day), and `availableAt` (ISO timestamp with offset for when that count was available). Supply one aggregate per resort and date. Keep the file private and omit individual identifiers. Lift boardings count repeated trips and need a separate measure.

The estimate uses the median of past observations from the same weekday, with a minimum of three samples. When there are fewer matching dates, it tries weekdays or weekends, then all earlier dates. The range shows the 20th and 80th percentiles of the sample. The replay predicts each historical day using only counts available before that local date and compares mean absolute error with an all-days median over the same replay dates. Missing history leaves the estimate and error blank. This report measures an attendance baseline. The simulator's current population and equipment split remain scenario inputs.

## Heavenly trip-planning pilot

The pilot covers the modeled Canyon Express sector. **Day plan → Heavenly day-plan accuracy** shows the last saved evening and morning predictions, the ski date, and the coverage behind each result. The forecast assumes a frontside carver on intermediate-or-easier runs. Results for other profiles, sectors and resorts require their own verification.

The existing half-hourly maintenance job saves the first complete forecast available from 18:00 through 21:59 for the next ski day, and from 06:00 through 07:59 for that morning. All times are at Heavenly. The previous evening uses the provider's hourly forecast for tomorrow. It has no access to tomorrow's station reading. Each edition is immutable, and a missed window stays missing. During 06:00–15:59 the service also polls Heavenly's published lift and trail status. It records the source timestamp, checks the Canyon lift, and requires both parts of Ridge Run to be open for an open match. Stale, unmapped and conflicting observations supply no confirmation. [Heavenly lift and trail status](https://www.skiheavenly.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx)

Run `pnpm validate:pilot` for the current database aggregates. The publisher snapshots those aggregates for `GET /api/forecast-pilot` every 15 minutes. Production read and write routes are described in the [forecast delivery guide](./forecast-delivery.md). The service must be running during each collection window. Existing feedback rows remain in place. The pilot stores its editions separately so collecting two forecasts never doubles a training vote.

A favorable pick requires a recommended lap, at least 30 cm of modeled cover, and a favorable surface with limited ice, wetness and bumps. For the same candidate laps, the simple comparison rule uses temperature, new snow and morning grooming. A verified closure counts as a miss. For an open trail-hour, a strict majority of riders reporting firm/icy or wet conditions also counts as a miss. The combined miss rate divides misses by confirmed closed hours plus confirmed open hours with a matched surface. Separate surface and closure counts show partial coverage. Surface agreement also compares both classifiers on every trail-hour with a majority report. Storm and freeze-thaw groups use conditions forecast at issue time and can overlap.

Review evening and morning results separately across later independent ski dates, including the per-date counts and weather breakdowns. Keep trip recommendations experimental while misses, coverage, or comparison with the simple rule remain uncertain. A calibration release alone does not establish trip-planning accuracy.

## Neon feedback database pilot

Run `pnpm validate:neon --sqlite-only` for the synthetic baseline. To compare with an isolated Neon project, supply its direct Postgres connection string as `ALPINE_NEON_PILOT_URL` through a local secret and run `pnpm validate:neon`. The script verifies TLS, creates the feedback schema in a transaction, and verifies that rolling back removes the schema and all fixtures.

Both runs use the same report intake and validation code. The comparison covers report retries, conflicting submissions, a tied vote, first-issued forecasts, late and unmatched reports, independent station readings, and the time-to-softening summary.

## Neon migration and rollback rehearsal

Run `pnpm validate:neon-cutover` with `ALPINE_NEON_PILOT_URL` set to the isolated Neon project. Use `--sqlite-only` for an offline check of the same fixtures and snapshot functions. The hosted run creates two uniquely named schemas in the pilot, then removes those schemas. It exercises forecast publication and capture, the evening and morning editions, dated operator status, and the scheduled maintenance handler with synthetic inputs for SNOTEL, CDEC, BC Snow Survey and JMA. It checks retry behavior and verifies that an interrupted write rolls back the whole batch.

The rehearsal copies seven tables from a temporary SQLite file to Neon, reopens the connection to confirm the import was committed, and takes a fresh Neon snapshot after accepting a report. It restores that snapshot to a separate SQLite file. It compares row counts, SHA-256 hashes of every table's content, and the station, trail and operator validation reports. The originating SQLite file remains available to compare against the pre-switch state.

The report service, publisher and validation commands resolve the same backend. An explicit `ALPINE_FEEDBACK_PG_URL` takes priority, followed by an explicit `ALPINE_FEEDBACK_DB` for an independent SQLite file, then the private Neon connection file. A fresh host without these settings uses its local SQLite database.

For a SQLite-to-Neon cutover, create the private `~/.alpine-ski-sim/feedback-cutover.lock` marker, stop report intake and drain all SQLite writers. With a private Neon credential file, run `pnpm feedback:migrate-neon --credential-file /path/to/private/connection.url --activate`. The command retains a verified SQLite backup and reconciliation manifest in a private cutover directory. It activates the Neon credential only after matching all seven table hashes and validation results. Remove the maintenance marker and resume the writers. Confirm the service, publisher and validator all use Neon with the same configuration.

For a rollback after Neon has accepted writes, pause and drain again, take a fresh Neon snapshot, and restore and reconcile it in a new SQLite file before resuming intake. Point every writer at the recovered file. Keep the pre-cutover backup as a record of the original SQLite state.
