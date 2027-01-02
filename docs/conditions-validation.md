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

In **Day plan → Report trail conditions**, a skier selects the named trail, the resort-local date and hour, and the predominant surface they actually skied. The local simulator accepts reports for every modeled resort, including when a weather preset is on screen. The public reporting beta covers Heavenly. The Google-enabled build requires a Google account with a verified email. The backend verifies the Google ID token at sign-in and checks the resulting session on every submission. The report stores the observed fields and a retry key. The general reporting API derives that key from the account subject and the trail-hour, so a second submission from another device counts once. The Heavenly beta retains its one-vote-per-invitation rule. The reports table contains no email addresses or Google tokens.

### Receiving reports

The detached frontend on port 5189 proxies reports, authentication and forecast reads to the separate Node backend. For a public static deployment, forward the authentication and report routes, including the Google callback, to the backend. Configure the Google web client as described in [Google sign-in for trail reports](forecast-delivery.md#google-sign-in-for-trail-reports). The browser always posts to its own origin. The default service listener is `127.0.0.1:5191`. On this host, the service and validator share Neon through `~/.alpine-ski-sim/feedback-postgres.url`. Keep that file private. Run `pnpm --silent feedback:status` to verify the active backend. A separate instance can set `ALPINE_FEEDBACK_PG_URL` with a private Neon connection string, or set `ALPINE_FEEDBACK_DB` to operate on an independent SQLite file.

```sh
ALPINE_FEEDBACK_DB=/var/lib/alpine/feedback.sqlite pnpm feedback:serve
```

The Mac publisher runs every 15 minutes. Starting at 06:00 resort time, it saves the shared engine’s trail forecast inputs, predicted surface and model version. If the morning capture was missed, it saves only hours that have yet to begin. A failed weather request is retried in the next cycle. Reports without a matching forecast are retained and counted as unmatched. The historical station replays remain available separately.

```sh
pnpm validate:trail-hours --holdout-resort furano-jp
```

The audit matches submissions to forecasts captured before the reported hour began. It compares the issued prediction and a simple temperature, fresh-snow and grooming baseline on shared trail-hours. It reports missed firm surfaces and estimates softening error when firm and corn reports bracket the transition on the same trail. It shows results for the United States, Canada and Japan by resort, including the named holdout and the latest quarter of distinct reported dates. Forecasts archived before the baseline was introduced can still be scored against reports, with their baseline counts shown separately.

For a cross-resort comparison, collect reports on a named modeled trail with the local date, hour and predominant observed surface. A resort-wide snow report or station reading cannot locate a trail’s softening time. The initial local audit had 690 archived trail-hours and zero firsthand submissions.

### Daily feedback batch

The Mac login job `com.snow-on-the-slopes.daily-close` runs at 00:15 on the publishing Mac, whose system time zone is America/Los_Angeles. It also checks on login and after a missed calendar event on wake. Run `python3 scripts/install-daily-close.py` to install or refresh it. The job reads the shared archive directly, so the ski app and its web servers can be closed. The backend's existing timer can also request a close. Both paths use the same database lock and dated receipt. A failed close retries, and a longer outage processes each missed ski date in order.

Read a date with `pnpm feedback:batch-report --date YYYY-MM-DD`. New receipts include a `closedDay` section for all playable resort IDs, the actual assessment time, depth and temperature matches against later station measurements, and separate surface matches against firsthand accounts. The weather input supplies a comparison baseline. A resort with no evidence is listed explicitly. Processing continues with zero skier reports and records an ineligible calibration when there is insufficient evidence. Existing receipts retain their original assessments.

For job status use `launchctl print "gui/$(id -u)/com.snow-on-the-slopes.daily-close"`. The last exit code and `~/.alpine-ski-sim/validation/daily-close.log` show whether the last trigger completed or reused a batch. To catch up manually, run `pnpm feedback:pipeline --summary`. A logged-out or powered-off Mac catches up after the account next logs in. Original forecast issuance times are preserved.

### Fitting and releasing a calibration

The Mac evaluates skier reports in one daily batch scheduled for **00:15 America/Los_Angeles**. The batch includes resort-local ski dates through the preceding Pacific calendar date. Skier submissions are saved as they arrive. Each batch reads all eligible reports committed when it takes its database snapshot, so a later submission about an earlier ride enters the next batch. The stored report records the last ski date included, processing time, new report count and cumulative evidence. Restarts reuse the completed result. After downtime one catch-up batch includes the accumulated reports; a failed run can retry. It joins votes to the saved forecast by resort, named trail, local ski date and hour. A majority contributes one labeled trail-hour. The evaluation counts unmatched submissions, disputed hours, late forecasts and unusable feature records separately. Replay uses the issued forecast’s temperature, wetness, powder, crust, ice, mogul height and corduroy. All seven values must be finite. Station measurements have their own validation path.

A single shared calibration adjusts the wetness and powder scales used by the engine's trail-surface classifier. Each scale can be 0.8, 1.0 or 1.2. The trainer fits the scales on earlier dates, then compares them with the current calibration. The private daily scorecard shows the latest evaluation time and the evidence available for each sample.

| Sample | Minimum distinct trail-hours | Minimum local ski dates | Minimum observed surface types |
|---|---:|---:|---:|
| Fit the scales, excluding Furano | 20 | 4 | 2 |
| Evaluate on later dates, excluding Furano | 10 | 2 | 2 |
| Test the same candidate separately at Furano | 10 | 2 | 2 |

The newest quarter of distinct non-Furano dates (at least two fresh dates when available) is reserved for testing. The Furano check uses reports on or after that cutoff. A release needs better overall agreement on the later dates. For every represented resort, including Furano, correct predictions must hold steady or increase and missed firm surfaces must hold steady or decrease. The report gives the replayed current and candidate scores. It also compares both with the archived weather baseline on the same subset of trail-hours where a baseline exists. New releases reserve dates after the last release's validation cutoff.

**Run the pipeline.** `pnpm feedback:pipeline` completes the latest due batch or returns its saved result. A passing batch stages its candidate. `pnpm feedback:batch-report` reads the latest assessment, and `pnpm feedback:batch-report --date YYYY-MM-DD` reads an archived batch by its last included ski date. The daily validator’s `pnpm feedback:train` command also reads the completed batch. An explicit alternate `--holdout-resort` computes a diagnostic preview using completed ski dates. `pnpm validate:daily` refreshes the scorecard. With zero reports, all three sample counts are zero and the calibration stays at its current version.

**Review and apply.** A passing evaluation includes a SHA-256 candidate ID. The Mac keeps its private snapshot in `~/.alpine-ski-sim/validation/feedback-candidates/<id>.json`. The snapshot contains the parent calibration, engine version, evaluation, consensus labels, and as-issued inputs and forecast provenance. The same evidence produces the same file. Run `pnpm feedback:replay --candidate <candidate-id>` to verify the checksum and reproduce the comparison from the frozen evidence offline. Apply the reviewed candidate locally with this command.

```sh
pnpm feedback:train --apply --candidate <candidate-id>
```

Replace the placeholder with the 64-character ID. The command verifies that the latest completed batch recommends the selected ID, reproduces the decision from its frozen evidence and checks the active parent calibration. A later batch with a different candidate requires reviewing the new ID. The shared calibration file records the applied ID. Repeating the same promotion is idempotent. Inspect `src/sim/surface-calibration.json`, rebuild, and use the existing release process to publish a reviewed change.

**Rehearse without skiers.** `pnpm feedback:rehearse` uses an in-memory SQLite database, a loopback reporting endpoint with test identities, and a temporary model file. It exercises report retries, disputed and missing observations, fitting, rejection, candidate replay and exact promotion. Synthetic outcomes stay inside the test and supply no live accuracy evidence.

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

### November 25, 2026 accuracy baseline

The first-issued archive had 2,258 trail-hours and zero firsthand reports or observed firm-to-corn transitions. The table uses the current `dated-solar-surface-v4-operations/1` version and the same observed readings for the model and its weather baseline. The archive contains older versions that can be compared separately. The temperature baseline and the engine use the same base-to-summit weather interpolation here.

| Resort | Depth samples and dates | Depth MAE, model / weather (cm) | Temperature samples and dates | Temperature MAE (°C) |
| --- | ---: | ---: | ---: | ---: |
| Heavenly | 18 / 2 | 2.48 / 13.87 | 18 / 2 | 2.45 |
| Palisades Tahoe | 18 / 2 | 3.16 / 5.37 | 18 / 2 | 1.88 |
| Kirkwood | 18 / 2 | 1.67 / 14.06 | 18 / 2 | 1.33 |
| Northstar | 18 / 2 | 1.63 / 10.26 | 18 / 2 | 2.26 |
| Mammoth | 18 / 2 | 3.27 / 30.98 | 18 / 2 | 2.73 |
| June Mountain | 3 / 2 | 65.51 / 65.69 | 18 / 2 | 4.70 |
| Whistler Blackcomb | 18 / 2 | 13.57 / 12.28 | 18 / 2 | 1.67 |
| Cypress Mountain | 18 / 2 | 38.45 / 37.97 | — | — |
| Niseko United | — | — | 13 / 2 | 0.75 |
| Rusutsu | — | — | 13 / 2 | 1.30 |
| Furano | — | — | 13 / 2 | 1.67 |
| Zao Onsen | — | — | — | — |

June, Cypress and Whistler had the largest first-issued depth errors, over at most two dates each. Over a full reserved winter at the five SNOTEL sites, the model's weather-only depth error was 24.32 cm pooled, compared with 1.68 cm when initialized with a pre-opening station reading. The weather-only depth bias at Palisades averaged −41.46 cm. These comparisons motivate better opening depth inputs. The trail replay separately investigates the reported firm and icy runs.

### Overnight energy experiment

The candidate initializes the same shared engine with a 24-hour surface state that accounts for estimated shortwave radiation, cloud-dependent longwave loss, and sensible heat. The engine then evolves both states with identical weather and terrain. The current opening approximation uses air temperature, rain and snowfall. The candidate uses the provider's preceding-hour mean shortwave and applies its energy approximation at the base and summit points. It inherits the limitations of those points and the simulated grooming and traffic. [Hourly weather definitions](https://open-meteo.com/en/docs) · [Snowpack cold-content study](https://tc.copernicus.org/articles/12/1595/2018/)

```sh
pnpm --silent validate:surfaces --compare-opening-energy --holdout-resort cypress-bc
pnpm validate:conditions --dataset tests/fixtures/mammoth-ca-conditions.json.gz --split holdout --opening-energy
```

Repeat the station command without `--opening-energy` for the current engine. Run both with `--weather-only` to withhold the pre-opening station reading. The paired 2025–26 replay had 5,887 snow-depth readings at five stations. Candidate MAE was 1.666 cm with the station anchor and 24.295 cm with weather alone, compared with 1.681 cm and 24.320 cm respectively. The largest per-resort MAE increase was 0.043 cm in the weather-only Kirkwood replay. Station temperatures were identical between the two physics variants.

| Historical trail-surface sample | Current | Simple weather rule | Candidate |
| --- | ---: | ---: | ---: |
| Mammoth 2024 calibration dates | 1/2 | 0/2 | 1/2 |
| Mammoth April and May 2026 reserved dates | 0/2 | 0/2 | 2/2 |
| Mammoth Mambo, November 2023 first-chair report | 0/1 | 0/1 | 0/1 |
| Heavenly broad afternoon report | 1/1 | 0/1 | 1/1 |
| Cypress Collins, reserved resort | 0/1 | Time dependent | 0/1 |

The reserved Mammoth cases missed a firm surface in April and predicted slush for a corn report in May. The candidate corrected both, but the two 2024 cases swapped which report was correct. Cypress's broad morning window can be scored head-to-head because both physics variants disagree with the reported corduroy throughout. The simple weather rule agrees during only part of that window. Across all reports there is still no observed firm-to-corn bracket on the same named trail and day. Keep the candidate in private validation until later firsthand observations and a qualifying resort holdout support promotion. [Mammoth Mambo report](https://www.mammothsnowman.com/2023/11/28/mammoth-mountain-photo-snow-report-6/) · [Cypress Collins report](https://www.wtfbc.ca/viewtopic.php?p=44706)

### Saving paired forecasts before the ski day

The Daily Snow Validator uses these commands to collect a weather-only reference, the candidate and the simple baseline from the same Open-Meteo response. The capture targets the following resort-local date so the existing afternoon California run can also record Japan's morning hours. The files stay in the local validation archive. Retries preserve the first forecast for each named trail-hour. When a new area adds trails on an already captured date, the validator saves only the new coverage in a separate file.

The report matches rider observations directly to that archive by resort, trail, local date and hour. A trail-hour counts once when more than half its reports agree on a surface and the capture preceded the start of the hour. This also covers days when only the experiment saved a forecast. The chronological evaluation excludes Furano and reports it separately.

```sh
node scripts/opening-energy-evidence.mjs capture
node scripts/opening-energy-evidence.mjs report --holdout-resort furano-jp
```

The first validator capture saved 656 paired trail-hours across all 12 resorts. The next-day capture verified full 08:00–15:00 coverage at each resort, totaling 784 paired trail-hours across that set of resort-local dates. These are forecasts awaiting observations.

For a new dated trail report without existing replay weather, fetch base and summit inputs and provide the observation file to the benchmark. The downloaded reanalysis supports a historical replay.

```sh
pnpm fetch:validation 2024-02-12 --trail-only --resort cypress-bc --output /tmp/cypress-trail-replay.json.gz
pnpm --silent validate:surfaces --observations /path/to/observations.json --replay /tmp/cypress-trail-replay.json.gz
```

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

## Opening snow depth at the station elevation

Brighton and Solitude used the same 33.02 cm Brighton SNOTEL reading on November 26 and 27, 2026. The station forecast interpolated between base depth and average upper-trail depth. Brighton had 287 qualifying upper-trail grid cells. Solitude's playable sector had zero, so the engine substituted base depth for the upper endpoint. On November 27 this produced 18.12 cm at Solitude's station elevation at opening.

The private candidate anchors the opening profile at the measured elevation, preserves the gridded base-to-summit gradient, and adds the engine's simulated accumulation and melt since 08:00. Depth stays at or above zero. Hours without an eligible opening measurement retain the current engine estimate. The public simulator continues to use the current model. The local day plan identifies the input used by the displayed forecast, including the observation time when a station was used.

| Comparison | Paired resort-hours | Current MAE | Candidate MAE | Gridded weather MAE |
|---|---:|---:|---:|---:|
| First-issued editions replayed, November 23–27 | 377 | 7.27 cm | 6.17 cm | 13.64 cm |
| Five California resorts, winters 2021–22 through 2025–26 | 29,089 | 3.06 cm | 3.02 cm | 26.05 cm |
| Reserved 2025–26 winter within that sample | 5,985 | 1.89 cm | 1.73 cm | 24.16 cm |

The November comparison covers 15 of 19 playable resorts, with 350 distinct station-hours across 13 stations. Each resort has its own prediction, and nearby resorts can share an observation. Of 422 matched resort-hours, 45 lacked an immutable edition ID and were excluded. The replay checks the original model and weather values against each recovered edition. Historical results use archived weather reanalysis. All three comparisons measure snow depth at station elevations.

| Resort | November resort-hours (dates) | Current MAE | Candidate on original inputs | Candidate with reconstructed regional input |
|---|---:|---:|---:|---:|
| Brighton | 18 (2) | 0.94 cm | 0.89 cm | — |
| Solitude | 18 (2) | 15.32 cm | 1.32 cm | — |
| June Mountain | 12 (4) | 52.29 cm | 52.29 cm | 52.29 cm |
| Cypress | 32 (5) | 26.69 cm | 26.69 cm | 23.94 cm |
| Whistler Blackcomb | 45 (5) | 7.84 cm | 7.84 cm | 7.00 cm |

The regional reconstruction found timestamp-eligible readings for 12 Cypress hours, 18 Whistler hours, and zero June hours. Provider archives do not establish when those readings first became available to a forecaster. At launch the Mac began recording actual receipt times from the existing BC Snow Survey and CDEC polls. It also uses SNOTEL readings already frozen in the weather edition.

Starting at 06:00 resort time, the Mac publisher freezes the candidate, current engine and weather estimates together before each target hour. The first eligible edition owns the day’s remaining hours. The private daily scorecard joins subsequent observations by resort, station, date and hour. It shows issued hours, matched hours, dates, station-input counts and the three errors for each resort. The four Japanese resorts currently lack an eligible depth comparison. Review each resort separately on future dates, including weather-only forecasts and thin-snow days, before broad use. Trail surface accuracy still needs trail-hour observations.

Reproduce the comparisons from the repository root. The optional cache holds verified weather editions locally.

```sh
node scripts/compare-opening-depth.mjs --from 2026-11-23 --through 2026-11-27 --cache /tmp/ski-depth-editions
node scripts/compare-opening-depth.mjs --dataset tests/fixtures/heavenlyConditionsValidation.json.gz
node scripts/compare-opening-depth.mjs --dataset tests/fixtures/mammoth-ca-conditions.json.gz
pnpm validate:daily
```

For a separate regional reconstruction, add `--reconstruct-inputs` to the dated command. BC publishes a rolling file, so coverage can change on later downloads.

### Morning input coverage and June station comparison

The Mac records the station, observation time, earliest proven local receipt, and source of the first saved forecast for each resort-local opening. An archived edition with a matching revision proves that its station reading was present by the original fetch time. Provider archives can establish when the station took a measurement. The private receipt log establishes when it reached the Mac.

The daily scorecard distinguishes a reading available before first chair, a stale reading, a late receipt, and an opening with incomplete monitoring. If the operator opens after 08:00, the simulator still initializes at 08:00. The observation must meet the existing 12-hour freshness rule at the modeled cutoff. The observation age displayed for the skier’s opening is measured at first chair. An early weather-only edition and a measurement available later that morning can both be correct. On November 27, all 19 first-edition revisions were recovered. Twelve used a station and seven used weather alone.

June's comparison replays the original morning weather and projects each candidate station from its own elevation to the common Mammoth Pass target. All methods are scored on the same later readings. Across November 24–27 there were 12 usable scoring hours on four dates. The current model averaged 52.29 cm absolute error and gridded weather averaged 52.30 cm. Mammoth Pass had zero eligible morning inputs on these dates. The comparison used hourly snow depth with unit, timestamp and quality checks. Flagged and negative readings were excluded. [California DWR station metadata](https://cdec.water.ca.gov/dynamicapp/staMeta?station_id=MHP)

| Input station | Distance from June resort reference | Elevation | Mornings with an eligible archived observation | Mean absolute error |
|---|---:|---:|---:|---:|
| Virginia Lakes Ridge | 38.3 km | 2,865 m | 4 of 4 | 29.18 cm |
| Dana Meadows | 22.8 km | 2,975 m | 4 of 4 | 56.23 cm |
| Tuolumne Meadows | 27.7 km | 2,591 m | 4 of 4 | 57.11 cm |
| Tioga Pass Entrance | 23.9 km | 3,031 m | 4 of 4 | 77.00 cm |

Agnew Pass, Gem Pass, June Mountain Summit, and the June Mountain Weather Plot supplied no eligible opening depth in this replay. The site elevations at Gem Pass and June Mountain Summit also exceeded the modeled range. The independent Mammoth Pass target is about 16 km from June and supplied readings of only 0–2.54 cm in the matched sample. Error against that target measures agreement with that sensor. Actual June trail depth remains unverified. [Resort station directory](https://www.mammothmountain.com/on-the-mountain/detailed-weather) · [NRCS Virginia Lakes Ridge](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=846)

Virginia Lakes Ridge earned a private prospective comparison. The existing Mac station worker collects during the 05:00–08:59 Pacific window. The publisher freezes the alternative alongside the current model and weather on the same edition and target hours. The input must have reached the Mac by issuance. A missing eligible reading leaves the current estimate in that hour’s comparison. The regular June forecast and its scoring target retain their existing sources.

For Japan, seven official JMA 07:00 JST maps from November 22–28 were checked within a 30 km search radius. Niseko had Kimobetsu at 264 m and 22.6 km, and Furano had Ikutora at 350 m and 24.6 km. Both supplied depth on all seven mornings within the respective modeled elevation ranges. The private trial below measures receipt time and compares each gauge with a nearer site. Rusutsu and Zao had zero stations meeting both the distance and elevation criteria with a measured depth in this sample. [JMA station inventory](https://www.jma.go.jp/bosai/amedas/const/amedastable.json) · [JMA November 28 morning observations](https://www.jma.go.jp/bosai/amedas/data/map/20261128070000.json)

```sh
node scripts/compare-opening-depth.mjs --june-sources --from 2026-11-23 --through 2026-11-27 --cache /tmp/ski-depth-editions
node scripts/audit-japan-depth.mjs --through 2026-11-28
node scripts/compare-japan-depth-sites.mjs --through 2026-11-27
```

The December 4 review uses the seven fixed local dates in `trial-2026-11-28.json`, including on a later retry. Each resort has matched hours and dates, candidate/current/weather errors, and the number of hours improved, worsened or tied relative to the current model (within 0.01 cm is a tie). June’s alternate-input results and receipts are recorded separately.

### Niseko and Furano snow-depth trial

The Mac saves the first eligible edition for each local date. The candidate uses a quality-checked measurement received before both issuance and first chair, then carries the engine’s predicted change in depth through the day. A missing opening input leaves the issued engine value in the comparison. Each forecast can be scored only after its target hour against that exact gauge and measurement time. The private `japanDepthTrial` section shows matched hours, distinct dates and absolute errors. For hours with a proven opening reading, it compares four estimates on the same observations: the candidate, the current engine, gridded weather, and the morning reading held constant. The second, nearer gauge gives a separate measure of spatial disagreement.

The existing station poll checks the four gauges in JMA’s three-hour files and fills missing hours from up to two shared national maps per poll. Zero depth is a valid observation. Missing values and flagged depths are skipped. The local journal retains the first receipt timestamp across retries. Seven completed Japanese ski days (November 21–27) yielded 63 of 63 paired ski hours per resort, including 13 hours per resort recovered from the national maps. The greatest simultaneous difference was 8 cm at both pairs. The gauges sit outside the ski areas, so slope-level accuracy still needs independent observations from the mountain. [Hourly evidence](../ops/snow-accuracy/japan-depth-gauge-pairs-2026-11-27.json) · [JMA observation network](https://www.jma.go.jp/jma/en/Activities/amedas/amedas.html)

## Daily validation on the Mac

Run `pnpm validate:daily` for the current private scorecard. Open `~/.alpine-ski-sim/validation/daily/latest.md` for the resort table or `latest.json` for all seven local dates and the fixed trial. A successful run also writes a JSON snapshot named for the Pacific date. Set `ALPINE_VALIDATION_DIR` to use an isolated directory. Keep this directory with the Mac's private application data.

The detached backend polls mapped resorts every 15 minutes during their daytime collection windows. [Publisher schedule and weather inputs](forecast-delivery.md#running-the-publisher) It records a successful opening forecast only after saving a complete edition for that resort's local ski date. At the time of the save, both the weather provider timestamp and the fetch must be within the previous hour. A dated primary-lift opening, when supplied by a current operator feed, sets the deadline. If several dated hours arrive, the earliest applies. Otherwise the scorecard labels the engine's 08:00 local opening assumption. An edition completed exactly at the cutoff is late. The time recorded is when the Mac verified the saved edition, independent of when a skier requests it.

The private SQLite journal groups equivalent polling results by local date. First completion time, revision and source timestamp survive restarts. A later success keeps the earlier failure evidence. Days before monitoring began are marked unmonitored. Days without a recorded pre-opening attempt are distinguished from an upstream HTTP error, incomplete edition or stale weather. The roster is fixed for the trial. New playable resorts join the rolling daily scorecard immediately. The common trial starts on the first date with an opening still ahead at every resort under the modeled clock. The scorecard also lists the separately frozen trail forecasts available for scoring. The Mac starts that capture at 06:00 local, and Heavenly's public backend manages its own capture.

After 16:45 local on the final trial date at every resort, the next successful daily check freezes the common dates, opening results and scores in `trial-YYYY-MM-DD.json`, named for the first trial date. A later restart still scores those exact dates.

The existing daily validator and the Mac's half-hour maintenance job both check the 16:45 Pacific reporting deadline. The first successful check after the deadline writes the daily scorecard. After downtime, the next check reads the surviving journal and reconstructs the preceding local dates. It never backdates a publication or fills a missed day with a newer forecast. A feedback-database outage leaves the opening counts readable and marks measurement sections unavailable. The next maintenance check retries. `pnpm dev:status` checks the detached backend. The report uses the existing provider polls and a read-only transaction against the configured feedback database.

Each station comparison pairs the same resort, station, date, hour and metric, and requires an observation taken after issuance. The two mean absolute errors use exactly those matched hours. The JSON records the last independent reading per metric, polling result, eligible estimates, observation counts and units (centimeters or degrees Celsius). Firsthand trail scores use one majority observation per trail-hour with a forecast issued before the target hour. Ties and unmatched reports contribute no score. Zero reports leave accuracy undefined. The scorecard does not train or promote a calibration.

The [November 27 quality review](simulation-factors.md#twenty-simulation-improvements-verified-november-27-2026) includes the held-out elevation-weather experiment, the exact hourly pairing command, and results by resort.

## Cross-resort daytime snow depth

The historical replay compares four snow-depth estimates at a named gauge on the same 09:00–16:00 local hours.

| Estimate | Inputs |
|---|---|
| Current simulator | The weather and opening inputs the public engine supports at that resort. June, British Columbia and Japan use gridded weather for this control. |
| Constant morning depth | The measured 07:00 depth held through the day. A zero reading is valid. |
| Elevation correction | The measured depth at the gauge plus the simulator’s change from its modeled opening depth at that elevation. This is the existing private opening-depth experiment. |
| Fitted daytime change | The measured depth plus a weighted combination of snowfall, positive degree-hours and change in gridded depth. The weights are shared across resorts. |

The fitted experiment selected one set of weights using four California winters ending in April 2025. Each fitting resort contributes equally. The coefficients were frozen before evaluating December 2025 through April 2026 and the new resorts. Regional reconstructions assume the 07:00 gauge value would have been available. Historical weather is reanalysis. The daily Mac comparison records when the gauge value actually arrived and when each forecast was issued. Both matter for a forecast a skier could have seen.

Run the checked-in calibration against the five California fixtures and the station datasets on the Mac. Every playable resort gets a row, including those without a comparable gauge. Shared gauges count once per UTC hour in the aggregate, with equal weight for the resort errors at that gauge. Each resort retains its own result.

```sh
pnpm validate:daytime-depth
```

For another supported archive, save the data in the private history directory. Five winters are fetched by default. Run the same command with the appropriate resort ID to reproduce that resort’s dataset.

```sh
mkdir -p "$HOME/.alpine-ski-sim/validation/station-history"
pnpm fetch:validation --resort niseko-jp --output "$HOME/.alpine-ski-sim/validation/station-history/niseko-jp.json.gz"
```

The replay reads USDA SNOTEL for the configured US gauges, CDEC for Mammoth Pass, the provincial UTC snow-depth matrix for Callaghan Creek, and JMA hourly observations for Kimobetsu and Ikutora. The BC adapter verifies the station ID and name. JMA’s archive uses different identifiers from its live feed. The adapter checks the station identity, hourly series, centimeter units and normal-value quality code. [BC snow archive](https://www.env.gov.bc.ca/wsd/data_searches/snow/asws/data/) · [JMA historical observations](https://www.data.jma.go.jp/risk/obsdl/) · [JMA quality codes](https://www.data.jma.go.jp/risk/obsdl/top/help3.html)

The Mac’s daily scorecard includes the fitted candidate, issued simulator and constant-depth baseline on matched hours. The fitted candidate requires a 07:00 observation received before 08:00 and by forecast issuance. An earlier edition issued before the observation arrives can still serve as the control for the separate opening trial. Evidence for trail-surface categories continues to come from independently reported trail-hours.

### November 27 cross-resort results

The held-out winter covered 15,861 distinct station-hours at 14 gauges serving 16 resorts. At a tolerance of 0.01 cm in resort-level mean absolute error, correcting the opening depth at the gauge elevation improved 11 resorts and tied five. The fitted daytime change improved eight resorts and worsened eight. Both experiments remain private. The comparisons below use the same measurement times in each row.

| Resort | Paired hours | Dates | Current MAE (cm) | Elevation correction | Fitted change | Constant morning depth |
|---|---:|---:|---:|---:|---:|---:|
| Heavenly Mountain Resort | 1207 | 151 | 1.59 | 1.32 | 1.98 | 1.72 |
| Palisades Tahoe | 1205 | 151 | 1.92 | 1.92 | 2.93 | 2.17 |
| Kirkwood Mountain | 1208 | 151 | 1.61 | 1.61 | 2.50 | 2.55 |
| Northstar California | 1059 | 137 | 1.19 | 1.19 | 1.66 | 1.68 |
| Mammoth Mountain | 1208 | 151 | 2.04 | 1.49 | 2.60 | 1.57 |
| June Mountain | 533 | 127 | 84.28 | 2.55 | 2.69 | 2.96 |
| Whistler Blackcomb | 1208 | 151 | 127.87 | 2.94 | 2.57 | 2.44 |
| Cypress Mountain | — | — | — | No five-winter gauge archive | — | — |
| Niseko United | 1152 | 151 | 13.41 | 1.26 | 1.52 | 1.44 |
| Rusutsu Resort | — | — | — | No eligible depth gauge | — | — |
| Furano Ski Resort | 1208 | 151 | 9.03 | 0.85 | 0.96 | 0.82 |
| Zao Onsen Ski Resort | — | — | — | No eligible depth gauge | — | — |
| Breckenridge | 1095 | 141 | 1.42 | 1.42 | 1.63 | 1.64 |
| Winter Park Resort | 1206 | 151 | 5.60 | 1.67 | 1.77 | 1.86 |
| Keystone | 1181 | 149 | 6.27 | 1.31 | 1.37 | 1.47 |
| Brighton | 1204 | 151 | 4.48 | 4.45 | 5.18 | 4.55 |
| Solitude Mountain Resort | 1204 | 151 | 24.73 | 4.47 | 4.99 | 4.55 |
| Vail | 1187 | 149 | 8.27 | 1.20 | 1.53 | 1.16 |
| Arapahoe Basin | 1181 | 149 | 1.30 | 1.30 | 1.36 | 1.47 |

On 5,887 California station-hours, current / elevation-corrected / constant-depth errors were 1.68 / 1.52 / 1.95 cm. On 5,873 Colorado and Utah station-hours the errors were 6.84 / 2.03 / 2.15 cm. June, Whistler, Niseko and Furano accounted for 4,101 hours with a weather-only control. The corresponding errors there were 55.05 / 1.80 / 1.75 cm. Regional gains depend on receiving the gauge measurement in time. Whistler, Furano and Vail each favored holding the morning measurement constant over the elevation correction on this winter.

At Solitude the station elevation lies between the base and summit. The current station proxy interpolates between base depth and an upper-piste summary that can fall back to base depth when the playable sector lacks upper cells. Solitude had zero upper-run cells, while Brighton had 287. The conditions panel now shows only base depth wherever upper-run samples are absent. Solitude’s mean opening discrepancy from the morning gauge was 21.66 cm on the matched hours. The elevation trial adjusts this discrepancy while preserving the engine’s daytime depth change.

Cypress had 32 prospective depth matches in the rolling scorecard, with current-model error of 26.69 cm. Its Mount Strachan gauge is present in the live file and absent from the provincial historical depth matrix used here. Rusutsu had 45 matched temperature forecasts and still needs a representative depth gauge. Zao Onsen’s configured station is below its scoring elevation range. Niseko and Furano each had three prospective station matches on November 28 in Japan. None of those six editions contained a verified 07:00 input before opening. Firsthand trail-surface matches remain a separate requirement.

The standard station-only replay now reads the exact hourly depth and temperature summaries from one conditions solve per date. Three interleaved timing runs of the 151-day Heavenly holdout reduced median runtime from 6.75 to 3.48 seconds. The complete 3,622-row report matched the earlier output byte for byte after decompression. A second parity check sampled one date from each of the five winters at every scored resort. All 1,657 observation rows and their summaries matched across the 80 resort-dates.

A complete forecast requires a full day of hour-ending snowfall at both elevations leading up to 08:00. A missing overnight interval or negative snowfall removes complete status. The conditions panel labels incomplete overnight snowfall explicitly. A verified sequence of zeroes still displays a dry opening.

### November 28 matched snow-depth comparisons

The private daytime trial freezes four depth estimates on the same weather revision, receipt of the 07:00 gauge reading, station and target hour. Those estimates are the current engine, the elevation correction, the fitted hourly change and carrying the morning reading forward. The raw weather estimate is also saved. A comparison requires the actual gauge timestamp to equal the target hour in the resort’s time zone and to follow issuance. If the feedback store is unavailable, the report marks the affected resorts and can still score received Japanese gauge measurements from the Mac journal.

The 2025–26 held-out winter used 15,861 distinct gauge-hours at 14 stations serving 16 resorts. The table groups the reanalysis weather from 07:00 through each target hour. Snow includes periods with both rain and snow. Where two resorts share a gauge, their errors are averaged per hour and counted once. Mixed means the two weather classifications differed. All errors are mean absolute depth errors in centimeters. [Per-resort results](../ops/snow-accuracy/depth-regimes-2026-11-28.json)

| Weather through the target hour | Gauge-hours | Current engine | Elevation correction | Fitted hourly change | Constant morning depth |
|---|---:|---:|---:|---:|---:|
| Dry | 10,265 | 14.84 | 1.43 | 2.10 | 1.55 |
| Rain only | 873 | 13.65 | 0.96 | 1.51 | 1.40 |
| Snow | 4,626 | 23.94 | 2.69 | 2.50 | 3.00 |
| Mixed classifications at a shared gauge | 97 | 8.32 | 2.97 | 3.63 | 3.09 |

The comparison uses reconstructed weather and a measured morning depth. Operational weather, missing morning inputs and observation delivery times can change the outcome. The daily scorecard and the fixed December 4 review show prospective errors by resort, local date and forecast precipitation. Confirm the pattern over independent local dates before choosing a method. Trail surface categories still require firsthand matches.

### Daily operator snow-depth evidence

The existing Mac maintenance worker checks for each configured operator once per completed local reporting day from 16:00 onward. A successful, empty or stale response completes that day's poll. A network or parsing failure can retry after one hour, up to three attempts that day. The journal retains each named area, depth, source update precision and actual local receipt in UTC. This supports a daily area-depth history. These rows have their own section in the rolling and fixed scorecards.

- Zao Onsen reports depth by named area with an update time in JST. On November 28 the operator reported 10 cm at Yokokura / Omori, 20 cm at Chuo, 35 cm at Juhyo / Summit and 40 cm at Utopia. Two other areas had blank depths and older dates. The published update time describes the report. The time of a physical measurement is unknown. [Zao official area table](https://zaomountainresort.com/ski/)
- Rusutsu supplies date-level snow accumulation for West, East and Isola. At the November 28 poll all three latest reports were dated October 23 and lacked a depth. The collector preserves measured zeros and leaves missing values empty. [Rusutsu official report](https://rusutsu.com/en/snow-and-weather-report/)
- The four Aspen Snowmass mountains use their own dated winter report. On November 28 the 04:33 local bulletin gave Aspen Mountain 33 cm and Snowmass 46 cm. Buttermilk and Aspen Highlands were closed and published zeros, which the collector left unscored. A report needs a current resort-local date, a unique issue time, open status, and consistent inch and centimetre values. The recorded depth refers to the operator’s reported base. No elevation-specific adjustment or trail-surface score is derived from it. [Aspen Mountain report](https://www.aspensnowmass.com/four-mountains/aspen-mountain/snow-and-grooming-report) · [Snowmass report](https://www.aspensnowmass.com/four-mountains/snowmass/snow-and-grooming-report)
- Cypress has a live Mt. Strachan gauge, 3A30P. The provincial historical depth matrix excludes it. For the December–April periods of the five study winters, the BC transportation archive supplied 18,137 rows at Mt. Strachan Precip and 3,620 at the summit station. All 21,757 snow-pack fields were empty. The ski operator’s mountain report was dated November 19 at the time of checking. Five-winter hourly coverage remains unverified. [Archive check](../ops/snow-accuracy/cypress-mt-strachan-archive-2026-11-28.json) · [BC Weather Archive](https://wa.th.gov.bc.ca/) · [Cypress official conditions](https://www.cypressmountain.com/mountain-report)

### December 8, 2026 regional station validation

The rolling seven-day Mac scorecard (`2026-12-01` through `2026-12-07`, snapshot generated `2026-12-08T00:45:16Z`) covers all 55 mapped resorts: **30 station-backed resorts** (23 USDA SNOTEL across 20 unique triplets, 2 BC Snow Survey, 1 California DWR CDEC, 4 Japan JMA; 30/30 polling `poll-complete`) and **25 resorts without an eligible public station**. The fixed 19-resort trial (`trial-2026-11-28.json`, `2026-11-28`–`2026-12-04`) remains unchanged.

Promotion of `dated-solar-surface-v5-opening-depth` on December 5 immediately improved regional non-SNOTEL and sub-range anchoring: on December 6–7, Whistler dropped from `10.08 cm` (Dec 1–5) to **`0.65 cm`** (vs `16.8 cm` weather), Cypress dropped from `11.05 cm` to **`2.04 cm`** (vs `29.4 cm` weather), and on December 5 Park City dropped from `38.6–53.7 cm` to **`1.1 cm`** while Solitude dropped from `14.43 cm` to **`1.5 cm`**.

However, the audit uncovered a production SNOTEL outage regression on December 6–7: **all 23 SNOTEL resorts dropped from 45/45 anchored hours on Dec 1–5 to 0/18 anchored hours on Dec 6–7**, reverting their first-issued morning editions to raw weather depth (`12.2–46.6 cm` MAE vs `0.95–3.22 cm` when anchored). Root cause in `coverage.sqlite`: `collectStationObservations` fanned out 23 concurrent unbatched AWDB HTTP requests and `refreshPublications` fired up to 10 parallel single-station SNOTEL fetches with a 3.2 s browser abort timeout, hitting `station-http-504` and `station-timeout` during peak morning reporting (`12:00–16:30 UTC`) with no fallback to fresh (`<= 12 h`) pre-cutoff observations already received in `depth_inputs`. Both paths now deduplicate and batch SNOTEL triplets (`<= 10` per AWDB request, 15 s server timeout with 5xx/timeout retry) and fall back causally to already-received `<= 12 h` pre-cutoff `depth_inputs` if live AWDB still times out.

| Resort | Station (Elevation) | Depth matched | 7d Depth MAE, model / weather (cm) | Dec 1–5 Depth MAE (cm) | Dec 6–7 Depth MAE (cm) | Temp matched | 7d Temp MAE (°C) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Heavenly (`heavenly-tahoe`) | SNOTEL `518:CA:SNTL` (2,603 m) | 63 / 63 | 9.26 / 27.71 | 0.99 | 29.93 | 63 / 63 | 1.28 |
| Palisades Tahoe (`palisades-tahoe`) | SNOTEL `784:CA:SNTL` (2,441 m) | 63 / 63 | 13.92 / 39.63 | 3.22 | 40.68 | 63 / 63 | 1.09 |
| Kirkwood (`kirkwood-tahoe`) | SNOTEL `1067:CA:SNTL` (2,548 m) | 63 / 63 | 1.56 / 5.75 | 1.06 | 2.83 | 63 / 63 | 1.17 |
| Northstar (`northstar-tahoe`) | SNOTEL `809:CA:SNTL` (2,060 m) | 63 / 63 | 5.07 / 11.97 | 0.95 | 15.36 | 63 / 63 | 1.25 |
| Mammoth (`mammoth-ca`) | SNOTEL `846:CA:SNTL` (2,865 m) | 63 / 63 | 1.78 / 3.44 | 1.57 | 2.30 | 63 / 63 | 1.58 |
| June Mountain (`june-ca`) | CDEC `MHP` (2,835 m) | 12 / 63 | 13.17 / 10.59 | 13.17 | — | 62 / 63 | 2.53 |
| Whistler Blackcomb (`whistler-bc`) | BC Snow Survey `3A20P` (1,017 m) | 63 / 63 | 7.39 / 14.32 | 10.08 | 0.65 | 63 / 63 | 0.95 |
| Cypress Mountain (`cypress-bc`) | BC Snow Survey `3A30P` (1,215 m) | 57 / 63 | 8.21 / 20.27 | 11.05 | 2.04 | — | — |
| Niseko United (`niseko-jp`) | JMA `16217` Kutchan (176 m) | — | — | — | — | 46 / 53 | 1.44 |
| Rusutsu (`rusutsu-jp`) | JMA `16281` Makkari (440 m) | — | — | — | — | 46 / 53 | 0.90 |
| Furano (`furano-jp`) | JMA `12626` Furano (174 m) | — | — | — | — | 46 / 53 | 2.13 |
| Zao Onsen (`zao-onsen-jp`) | JMA `35426` Yamagata (153 m) | — | — | — | — | 0 / 0 | — |
| Breckenridge (`epic-breckenridge-co`) | SNOTEL `415:CO:SNTL` (3,200 m) | 60 / 63 | 6.97 / 14.04 | 3.20 | 18.26 | 63 / 63 | 1.52 |
| Winter Park (`ikon-wp`) | SNOTEL `335:CO:SNTL` (3,444 m) | 63 / 63 | 10.06 / 14.35 | 7.48 | 16.53 | 63 / 63 | 1.39 |
| Keystone (`epic-keystone-co`) | SNOTEL `505:CO:SNTL` (3,386 m) | 63 / 63 | 9.25 / 23.74 | 2.00 | 27.35 | 63 / 63 | 1.09 |
| Brighton (`ikon-bri`) | SNOTEL `366:UT:SNTL` (2,679 m) | 63 / 63 | 9.14 / 26.69 | 3.00 | 24.49 | 63 / 63 | 0.87 |
| Solitude (`ikon-sol`) | SNOTEL `366:UT:SNTL` (2,679 m) | 63 / 63 | 12.15 / 14.81 | 14.43 | 6.43 | 63 / 63 | 0.82 |
| Vail (`epic-vail-co`) | SNOTEL `842:CO:SNTL` (3,136 m) | 63 / 63 | 6.56 / 16.56 | 1.15 | 20.09 | 63 / 63 | 1.04 |
| Arapahoe Basin (`ikon-aba`) | SNOTEL `505:CO:SNTL` (3,386 m) | 63 / 63 | 7.66 / 20.20 | 1.86 | 22.17 | 63 / 63 | 1.00 |
| Beaver Creek (`epic-beaver-creek-co`) | SNOTEL `1040:CO:SNTL` (2,896 m) | 63 / 63 | 8.95 / 20.30 | 1.85 | 26.70 | 63 / 63 | 0.88 |
| Copper Mountain (`ikon-cop`) | SNOTEL `415:CO:SNTL` (3,200 m) | 60 / 63 | 3.99 / 10.81 | 1.27 | 12.16 | 63 / 63 | 1.59 |
| Steamboat (`ikon-sb`) | SNOTEL `457:CO:SNTL` (2,512 m) | 63 / 63 | 7.82 / 21.98 | 1.95 | 22.49 | 63 / 63 | 1.17 |
| Stevens Pass (`epic-stevens-pass-wa`) | SNOTEL `791:WA:SNTL` (1,201 m) | 60 / 63 | 9.28 / 22.24 | 2.39 | 26.71 | 62 / 63 | 2.62 |
| Crystal Mountain (`ikon-crm`) | SNOTEL `642:WA:SNTL` (1,646 m) | 63 / 63 | 15.21 / 44.31 | 2.67 | 46.56 | 63 / 63 | 1.68 |
| Park City (`epic-park-city-ut`) | SNOTEL `814:UT:SNTL` (2,822 m) | 63 / 63 | 25.41 / 9.37 | 34.84 | 1.83 | 63 / 63 | 1.42 |
| Big Sky (`ikon-big`) | SNOTEL `590:MT:SNTL` (2,688 m) | 63 / 63 | 13.35 / 39.59 | 1.63 | 42.64 | 63 / 63 | 1.77 |
| Summit at Snoqualmie (`ikon-snq`) | SNOTEL `899:WA:SNTL` (914 m) | 8 / 63 | 0.00 / 0.00 | 0.00 | 0.00 | 63 / 63 | 0.97 |
| Alpental (`ikon-snq-alp`) | SNOTEL `672:WA:SNTL` (1,222 m) | 63 / 63 | 4.33 / 2.58 | 5.27 | 1.98 | 63 / 63 | 1.20 |
| Crested Butte (`epic-crested-butte-co`) | SNOTEL `380:CO:SNTL` (3,106 m) | 63 / 63 | 10.81 / 29.19 | 1.84 | 33.25 | 63 / 63 | 1.09 |
| Schweitzer (`ikon-szm`) | SNOTEL `738:ID:SNTL` (1,856 m) | 63 / 63 | 11.92 / 38.65 | 1.46 | 38.06 | 63 / 63 | 1.04 |

Remaining station and evidence gaps:
- **June Mountain (`june-ca`):** CDEC `MHP` temperature reported reliably (`62/63`, `2.53 °C` MAE), while `MHP` snow depth (`SENSOR_NUM 18`) had upstream dropouts (`12/63` hours, last reading `2026-12-05T19:00Z`). The private Virginia Lakes Ridge (`846:CA:SNTL`) shadow scored `14.14 cm` vs `13.17 cm` current and `10.59 cm` weather over those 12 hours.
- **Summit at Snoqualmie (`ikon-snq`):** Tinkham Creek SNOTEL (`899:WA:SNTL`, `914 m`) reported temperature continuously (`63/63`, `0.97 °C`), while early-season bare/intermittent snow depth produced only `8/63` matched hours (`0.00 cm` MAE).
- **Japan JMA (`niseko-jp`, `rusutsu-jp`, `furano-jp`, `zao-onsen-jp`):** Niseko, Rusutsu, and Furano scored `46/53` temperature hours (`0.90–2.13 °C` MAE) with no production depth gauge (in the private `japanDepthTrial`, Niseko/Kimobetsu improved depth MAE from `5.60 cm` to `1.65 cm` over 46 matched hours). Zao Onsen’s Yamagata gauge (`35426`, `153 m`) remains `outside-scoring-elevation` (`627 m` below resort base).
- **25 non-station resorts:** Aspen Snowmass (`ikon-asn-{ajax,hil,btm,sm}`), Fernie (`epic-fernie-alpine-resort-bc`), Kicking Horse (`epic-kicking-horse-bc`), Nakiska (`epic-nakiska-ab`), Snow Valley / Big Bear (`ikon-svmr`, `ikon-bbm-{bm,ss}`), and 15 Midwest/Eastern/Ontario/Quebec resorts lack a configured public elevation-matched snow gauge and rely on weather-only initialization plus operator depth reports where configured.

#### December 8, 2026 morning SNOTEL anchoring recovery

Following deployment of batched SNOTEL prefetch + causal `depth_inputs` fallback (`31c61ce`), the `2026-12-08` morning editions (`13:42Z` MST / `14:42Z` PST) recovered cleanly across **22 of 23 SNOTEL resorts** (up from **0 of 23** on Dec 6–7) plus both BC Snow Survey gauges (`whistler-bc` `17.0 cm`, `cypress-bc` `33.0 cm`):

| Group | Resorts anchored (`depth_shadow` `9/9` & `latest.json` `station`) | Observed anchor timestamp (UTC) | Notes |
| --- | ---: | --- | --- |
| Mountain / Rockies SNOTEL (`epic-beaver-creek-co`, `epic-breckenridge-co`, `epic-crested-butte-co`, `epic-keystone-co`, `epic-park-city-ut`, `epic-vail-co`, `ikon-aba`, `ikon-big`, `ikon-bri`, `ikon-cop`, `ikon-sb`, `ikon-sol`, `ikon-wp`) | **13 / 13** | `13:00Z` (`14:00Z` in `07:45` refresh) | All 13 froze `9/9` anchored hours at `13:42Z` (depth `25.4–66.0 cm`) |
| Pacific / Cascades / Idaho SNOTEL (`heavenly-tahoe`, `palisades-tahoe`, `kirkwood-tahoe`, `northstar-tahoe`, `mammoth-ca`, `epic-stevens-pass-wa`, `ikon-crm`, `ikon-snq-alp`, `ikon-szm`) | **9 / 9** | `13:00Z–14:00Z` | All 9 froze `9/9` anchored hours at `14:42Z` (Schweitzer `61.0 cm`, Palisades/Crystal `81.3 cm`, Heavenly `38.1 cm`) |
| Summit at Snoqualmie (`ikon-snq`, `899:WA:SNTL`) | **0 / 1** | — | Genuine upstream sensor gap: Tinkham Creek last reported `SNWD = 0 cm` at `2026-12-07T17:00Z` (`>12 h` old at `14:42Z`) |
| BC Snow Survey (`whistler-bc`, `cypress-bc`) | **2 / 2** | `12:00Z` (`13:00Z` in `07:45` refresh) | Both froze `9/9` anchored hours at `13:42Z` |
| June Mountain (`june-ca`, CDEC `MHP`) | **0 / 1** | — | Upstream CDEC `MHP` depth sensor remains silent since `2026-12-05T19:00Z` (private `juneStationTrial` `846:CA:SNTL` recorded `33.02 cm` at `14:00Z`) |

**Residual `11:13Z` AWDB `504`/timeout diagnosis & hardening:** `coverage.sqlite` logged 8 single-attempt (`x1`) station poll failures at `2026-12-08T11:13:44Z` — 4 `station-timeout` (`palisades-tahoe`, `mammoth-ca`, `epic-breckenridge-co`, `ikon-cop`) and 4 `station-http-504` (`epic-keystone-co`, `ikon-aba`, `ikon-bri`, `ikon-sol`), all inside chunk 1 of the 10-triplet AWDB batch (5 unique triplets, 3 shared across resort pairs), with zero failures across chunk 2 (`10..19`) or any subsequent cycle (`11:42Z–14:42Z`). To eliminate single-chunk gateway timeouts, `server/station-observations.mjs` now reduces `SNOTEL_BATCH_SIZE` from `10` to **`5`** unique triplets per AWDB call (4 lighter `~38 KB` chunks instead of 2 heavier `~77 KB` chunks), adds exponential retry backoff (`400 ms` base) on `5xx`/`429`/timeout, and retries individual triplet fallbacks once (`retries: 1`) instead of failing on the first transient `504`.

#### December 8, 2026 25-resort free-station expansion audit

All 25 previously unstationed scheduled playable resorts were audited against free official station catalogs (`USDA AWDB` active `SNTL`/`SCAN`/`SNTLT`, `BC Snow Survey` `SnowAll/` ASWS catalog, `California DWR CDEC`, `ECCC swob-realtime`, and `Alberta River Basins`). **13 resorts** qualified with live `2026-12-08` elevation-matched observations — **12 with live snow-depth anchoring + temperature** and **1 temperature-only** (`epic-kicking-horse-bc`) — expanding scheduled station coverage from **`30 / 55`** to **`43 / 55`** resorts (`38 / 55` depth-anchored, `41 / 55` temperature-scored) without adding any paid APIs or altering the fixed 19-resort opening trial.

| Resort (`id`) | Vertical span (m) | Candidate station (network, ID) | Distance | Station elev. (frac) | Live `2026-12-08` reading | Disposition |
| --- | --- | --- | ---: | ---: | --- | --- |
| Aspen Mountain (`ikon-asn-ajax`) | 2,425–3,431 | USDA SNOTEL `1101:CO:SNTL` Chapman Tunnel | 18.3 km | 3,075 m (`0.65`) | `45.7 cm` / `-20.0 °C` (`14:00Z`) | **Wired** (`depth` + `temp`) |
| Aspen Highlands (`ikon-asn-hil`) | 2,460–3,527 | USDA SNOTEL `1101:CO:SNTL` Chapman Tunnel | 20.5 km | 3,075 m (`0.58`) | `45.7 cm` / `-20.0 °C` (`14:00Z`) | **Wired** (`depth` + `temp`) |
| Buttermilk (`ikon-asn-btm`) | 2,401–3,012 | USDA SNOTEL `658:CO:SNTL` Nast Lake | 24.0 km | 2,655 m (`0.42`) | `30.5 cm` / `-22.0 °C` (`14:00Z`) | **Wired** (`depth` + `temp`) |
| Snowmass (`ikon-asn-sm`) | 2,474–3,625 | USDA SNOTEL `669:CO:SNTL` North Lost Trail | 24.4 km | 2,801 m (`0.28`) | `45.7 cm` / `-15.2 °C` (`14:00Z`) | **Wired** (`depth` + `temp`) |
| Fernie Alpine Resort (`epic-fernie-alpine-resort-bc`) | 1,059–2,098 | BC Snow Survey `2C09Q` Morrissey Ridge | 8.3 km | 1,860 m (`0.77`) | `30.0 cm` / `-3.0 °C` (`14:00Z`) | **Wired** (`depth` + `temp`) |
| Kicking Horse (`epic-kicking-horse-bc`) | 1,262–2,424 | BC Snow Survey `2A31P` Caribou Creek | 24.4 km | 2,201 m (`0.81`) | Temp-only `-6.0 °C` (`13:00Z`; no `SD` sensor) | **Wired** (`temp` only) |
| Snow Valley (`ikon-svmr`) | 2,049–2,388 | CDEC `YLP` Yellow Post (`durCode: E`, `:00` hrly) | 5.3 km | 2,362 m (`0.92`) | `10.2 cm` / `-3.3 °C` (`14:00Z`; peak `30.5 cm` Dec 2) | **Wired** (`depth` + `temp`) |
| Snow Summit (`ikon-bbm-ss`) | 2,125–2,494 | CDEC `YLP` Yellow Post (`durCode: E`, `:00` hrly) | 8.7 km | 2,362 m (`0.64`) | `10.2 cm` / `-3.3 °C` (`14:00Z`) | **Wired** (`depth` + `temp`) |
| Bear Mountain (`ikon-bbm-bm`) | 2,177–2,680 | CDEC `YLP` Yellow Post (`durCode: E`, `:00` hrly) | 11.0 km | 2,362 m (`0.37`) | `10.2 cm` / `-3.3 °C` (`14:00Z`) | **Wired** (`depth` + `temp`) |
| Stowe (`epic-stowe-vt`) | 400–1,116 | USDA SCAN `2041:VT:SCAN` Mount Mansfield (`UTC−5`) | 6.0 km | 704 m (`0.42`) | `7.6 cm` / `-3.8 °C` (`13:00Z`; `71 cm` Feb 2026) | **Wired** (`depth` + `temp`) |
| Stratton (`ikon-str`) | 608–1,183 | USDA SCAN `2042:VT:SCAN` Lye Brook (`UTC−5`) | 12.8 km | 744 m (`0.24`) | `0.0 cm` / `-2.1 °C` (`13:00Z`; `66 cm` Feb 2026) | **Wired** (`depth` + `temp`) |
| Mount Snow (`epic-mount-snow-vt`) | 590–1,093 | USDA SCAN `2042:VT:SCAN` Lye Brook (`UTC−5`) | 15.8 km | 744 m (`0.31`) | `0.0 cm` / `-2.1 °C` (`13:00Z`; `66 cm` Feb 2026) | **Wired** (`depth` + `temp`) |
| Loon Mountain (`ikon-loo`) | 262–929 | USDA SCAN `2069:NH:SCAN` Hubbard Brook (`UTC−5`) | 12.5 km | 451 m (`0.28`) | `0.0 cm` / `+0.8 °C` (`13:00Z`; `58 cm` Feb 2026) | **Wired** (`depth` + `temp`) |
| Nakiska (`epic-nakiska-ab`) | 1,500–2,257 | Nearest BC pillow `2C14P` Floe Lake (`70.4 km`) | 70.4 km | 2,090 m | Alberta River Basins has no public REST API; ECCC Bow Valley lacks snow depth & is below base | Unstationed |
| Okemo (`epic-okemo-vt`) | 353–1,013 | Nearest SCAN `2042:VT:SCAN` Lye Brook | 48.2 km | 744 m | Exceeds 25 km proximity gate | Unstationed |
| Sugarbush (`ikon-sug`) | 461–1,240 | Nearest SCAN `2041:VT:SCAN` Mount Mansfield | 40.2 km | 704 m | Exceeds 25 km proximity gate | Unstationed |
| Wildcat (`epic-wildcat-nh`) | 588–1,211 | None within 50 km in AWDB | >50 km | — | No active AWDB snow gauge within 50 km | Unstationed |
| Sugarloaf (`ikon-slf`) | 425–1,269 | None within 50 km in AWDB | >50 km | — | No active AWDB snow gauge within 50 km | Unstationed |
| Sunday River (`ikon-srv`) | 248–955 | None within 50 km in AWDB | >50 km | — | No active AWDB snow gauge within 50 km | Unstationed |
| Snowshoe (`ikon-sno`) | 994–1,470 | None within 50 km in AWDB | >50 km | — | No active AWDB snow gauge within 50 km | Unstationed |
| Afton Alps (`epic-afton-alps-mn`) | 213–310 | None within 50 km in AWDB | >50 km | — | Nearest MN SCAN (`2002:MN:SCAN`) is >95 km away | Unstationed |
| Boyne Mountain (`ikon-bmr`) | 218–352 | None within 50 km in AWDB | >50 km | — | No active AWDB snow gauge within 50 km | Unstationed |
| The Highlands (`ikon-bhr`) | 242–400 | None within 50 km in AWDB | >50 km | — | No active AWDB snow gauge within 50 km | Unstationed |
| Tremblant (`ikon-trb`) | 257–876 | ECCC `7045335` La Macaza (`15 km`, `252 m`) | 15.0 km | 252 m | Below resort base (`257 m`); valley airport gauge only | Unstationed |
| Blue Mountain ON (`ikon-blm`) | 230–451 | ECCC `6119296` Wasaga (`21.1 km`, `183 m`) | 21.1 km | 183 m | Below resort base (`230 m`); shoreline gauge only | Unstationed |

Implementation notes: Eastern USDA `SCAN` stations (`2041:VT:SCAN`, `2042:VT:SCAN`, `2069:NH:SCAN`) report hourly timestamps in fixed Eastern Standard Time (`dataTimeZone: -5`) rather than SNOTEL’s fixed Pacific Standard Time (`-8`), so `station.utcOffsetHours` (`-5`) is stored in their manifests and respected by both `parseSnotelPayload` and `parseStationData`. California DWR `CDEC` `YLP` (`Yellow Post`) publishes 15-minute event records (`durCode: "E"`), so `station.durCode` selects `dur_code=E` while `parseStationData` retains only exact top-of-hour (`:00`) readings. All 26 unique SNOTEL/SCAN triplets now batch across 6 sequential AWDB calls (`<= 5` triplets per call).

### Private NWS regional weather shadow comparison

To evaluate regional US National Blend of Models (NBM) forecasts alongside Open-Meteo before changing any public weather default, `server/nws-weather-shadow.mjs` runs a private, strictly causal shadow collector across all **35 US station-backed resorts** (`USDA SNOTEL`/`SCAN` and `California DWR CDEC`, excluding Canada and Japan). Public Open-Meteo forecast delivery, the five-winter historical replay, and the fixed 19-resort opening trial (`trial-2026-11-28.json`) remain unchanged.

- **Collection & storage (`coverage.sqlite`):** During `pnpm feedback:maintain`, `collectNwsWeatherShadow` polls `api.weather.gov` at most once per 60 minutes (inside an isolated `try/catch` so upstream NWS errors never affect station polling, forecast publishing, or daily validation exit status). Gridpoint metadata (`grid_id`, `grid_x`, `grid_y`, `grid_url`, `grid_elevation_m`) is cached in `nws_grid_cache` for 30 days, shared `grid_url` fetches are deduplicated, and ISO-8601 duration series (`PTnH`, `PnD`, `PnDTmH`) are expanded onto exact UTC hours (intensive variables repeated per hour; extensive `snowfallAmount` and `quantitativePrecipitation` divided evenly across interval hours and converted from `wmoUnit:mm` to `cm`/`mm`).
- **Strict pre-target causality & elevation adjustment:** Only future UTC hours strictly after both `updateTime` and local receipt (`target_at > issued_at` and `target_at > received_at`, capped to a 48-hour horizon) are written to `nws_weather_shadow` with `INSERT OR IGNORE` on `(resort, target_at)`, preserving the earliest pre-target forecast immutably. Because 2.5 km NWS grid elevations can differ by 200–800 m from mountain stations (for example Park City grid `2,007 m` vs SNOTEL `2,822 m`, Heavenly grid `2,187 m` vs SNOTEL `2,603 m`, Stowe grid `354 m` vs SCAN `704 m`), each row stores both raw `temp_c` and lapse-adjusted `adjusted_temp_c` using `resort.lapseRateCPerKm ?? 6.5 °C/km`.
- **Daily scorecard reporting:** `dailyValidation` attaches an additive `regionalWeatherShadow` section (not included in `fixedTrialComparison`) comparing `nwsRaw` and `nwsAdjusted` temperature against independent `station_observations` (`tempC`) and paired pre-target Open-Meteo `station_forecasts` on identical resort-station-hours, alongside hourly coverage counts for snowfall, precipitation, precipitation phase, and wind. `dailyScorecard` renders this summary in `## Regional weather shadow (NWS)` once NWS grid/forecast rows are present.

### Private Canada BC regional weather shadow (ECCC)

To extend regional shadow verification to Canada's **4 BC Snow Survey station-backed resorts** without consuming Open-Meteo quota, `server/eccc-weather-shadow.mjs` polls Environment and Climate Change Canada's free `api.weather.gc.ca/collections/citypageweather-realtime` endpoint on the same 60-minute throttled, isolated `try/catch` cadence inside `pnpm feedback:maintain`.

| Resort (`id`) | BC Snow Survey gauge (`elev`) | ECCC citypage site (`id`, distance) | Verified ECCC SWOB station (`elev`) | Temperature scoring |
| --- | --- | --- | --- | --- |
| Whistler Blackcomb (`whistler-bc`) | `3A20P` Callaghan Creek (`1,017 m`) | Whistler (`bc-86`, `6.8 km`) | `1100875` `WHISTLER - NESTERS` (`661.8 m`) | Raw + lapse-adjusted vs `3A20P` `tempC` |
| Cypress Mountain (`cypress-bc`) | `3A30P` Mount Strachan (`1,215 m`) | West Vancouver (`bc-99`, `8.1 km`) | `1108824` `WEST VANCOUVER AUT` (`170.9 m`) | Depth-only gauge (LOP / phase / wind coverage stored) |
| Fernie Alpine Resort (`epic-fernie-alpine-resort-bc`) | `2C09Q` Morrissey Ridge (`1,860 m`) | Sparwood (`bc-52`, `32.7 km`) | `1157631` `SPARWOOD CS` (`1,137.9 m`) | Raw + lapse-adjusted vs `2C09Q` `tempC` |
| Kicking Horse (`epic-kicking-horse-bc`) | `2A31P` Caribou Creek (`2,201 m`) | Golden (`bc-34`, `6.2 km`) | `1173220` `GOLDEN AIRPORT` (`787.9 m`) | Raw + lapse-adjusted vs `2A31P` `tempC` |

- **Storage & causality (`coverage.sqlite`):** Hourly `hourlyForecastGroup.hourlyForecasts` entries strictly after both issuance (`hourlyForecastGroup.timestamp.en`) and local receipt (`target_at > issued_at` and `target_at > received_at`) are stored immutably via `INSERT OR IGNORE` in `eccc_weather_shadow` with both raw `temp_c` and lapse-adjusted `adjusted_temp_c` (using the verified ECCC SWOB station elevation and `resort.lapseRateCPerKm ?? 6.5 °C/km`), plus `lop_pct`, normalized `precip_phase`, and `wind_kmh`.
- **Verification & scorecard:** Isolated live smoke test (`2026-12-08T17:35Z`) collected `96 / 96` pre-target hours across all 4 BC sites (`0` errors; `96` temp, `96` LOP, `96` phase, `92` wind). `dailyValidation` attaches the ECCC breakdown additively under `regionalWeatherShadow.canadaEccc` (leaving US NWS fields and `fixedTrialComparison` untouched), and `dailyScorecard` renders `### Canada BC weather shadow (ECCC)` once rows are recorded.

### Private Japan regional weather shadow (JMA)

To complete free regional weather shadow coverage across all **`43 / 43`** global station-backed resorts (`35` US NWS + `4` Canada BC ECCC + `4` Japan JMA, zero Open-Meteo quota), `server/jma-weather-shadow.mjs` polls official Japan Meteorological Agency forecast JSON (`https://www.jma.go.jp/bosai/forecast/data/forecast/{officeCode}.json`) on a 60-minute throttled, isolated `try/catch` cadence inside `pnpm feedback:maintain`.

| Resort (`id`) | AMeDAS gauge (`elev`) | JMA office (`code`) | Weather / 6h PoP area | JMA temperature point (`code`, `elev`) |
| --- | --- | --- | --- | --- |
| Niseko United (`niseko-jp`) | `16217` Kutchan (`176 m`) | Sapporo (`016000`) | Shiribeshi (`016030`) | Kutchan (`16217`, `176 m`, `Δ0 m`) |
| Rusutsu Resort (`rusutsu-jp`) | `16281` Makkari (`440 m`) | Sapporo (`016000`, shared) | Shiribeshi (`016030`) | Kutchan (`16217`, `176 m` → `440 m`) |
| Furano Ski Resort (`furano-jp`) | `12626` Furano (`174 m`) | Asahikawa (`012000`) | Kamikawa (`012010`) | Asahikawa (`12442`, `120 m` → `174 m`) |
| Zao Onsen (`zao-onsen-jp`) | `35426` Yamagata (`153 m`) | Yamagata (`060000`) | Murayama (`060010`) | Yamagata (`35426`, `153 m`, `Δ0 m`) |

- **Native granularity & strict causality (`coverage.sqlite`):** JMA's public forecast JSON provides daily minimum (`00:00 JST`), daily maximum (`09:00 JST`), 6-hour PoP, and daily weather codes/phrases — not hourly temperature series. Rather than fabricating hourly interpolation, `jma_weather_shadow` stores each native metric (`daily_min_c`, `daily_max_c`, `pop_6h`, `weather_code`) immutably via `INSERT OR IGNORE` on `(resort, metric, target_at)` only when `target_at > issued_at` (`reportDatetime`) and `target_at > received_at` (which also automatically filters JMA's `05:00`/`11:00 JST` past `00:00` duplicate entry). Office `016000` is fetched once per cycle for both Niseko and Rusutsu (3 HTTP GETs total).
- **Daily min/max scoring & verification:** Isolated live smoke test (`2026-12-08T18:06Z` / `2026-12-09 03:06 JST`) deduplicated `4` resorts into `3` office fetches (`0` errors, `20` pre-target rows: `4` upcoming `daily_max_c`, `12` `pop_6h`, `4` `weather_code` phases; `2026-12-09 00:00 JST` `daily_min_c` was excluded because midnight JST had already passed). `dailyValidation` attaches `regionalWeatherShadow.japanJma` (scoring settled JST dates `< todayJst` with `>= 18` observed `station_observations` hours and pairing against causal `08:00–16:00 JST` Open-Meteo `station_forecasts` when `>= 7` hours exist), and `dailyScorecard` renders `### Japan weather shadow (JMA)`.

#### December 8, 2026 first live regional shadow & quota checkpoint (`18:37Z`)

A read-only check of the live Mac journal (`coverage.sqlite`) and `pnpm forecasts:usage` verified all `43 / 43` station-backed resorts actively collecting (`0` errors, `0` Open-Meteo quota) with the first settled pre-target NWS hours already scoring against independent `station_observations` and paired Open-Meteo `station_forecasts`:

- **US NWS (`35` resorts, `1,750` stored hours, `70` settled, `36` matched & paired `tempC` hours across 32 resorts):** NWS raw MAE `2.63 °C` (bias `+0.69 °C`) improved to **`2.23 °C`** (bias `-0.52 °C`) after lapse-rate elevation adjustment, tracking closely alongside paired Open-Meteo **`2.26 °C`** MAE (`16` hours better / `20` worse). Multi-day prospective evidence is still needed before changing any weather default.
- **Canada BC ECCC (`4` resorts, `96` hours, `4` settled) & Japan JMA (`4` resorts, `20` targets, `4` upcoming `daily_max_c`):** Actively populated; awaiting the next hourly BC Snow Survey observation cycle and first completed JST day (`2026-12-09`) for initial settled matches.
- **Open-Meteo `2026-12-08` UTC budget (`18:37Z`, >77% of day elapsed):** `2,434 / 10,000` locations used (`594` current, `464` directory, `1,376` hourly) with **`0` rate limits**.

#### December 8, 2026 full-day regional weather shadow & station close (`2026-12-09T00:06Z`)

Read-only Neon + `coverage.sqlite` scoring at UTC day close confirmed **`43 / 43` station-backed resorts `poll-complete` (`0` errors for 8+ straight hours since `69f2efb` at `15:42Z`)** and yielded the first full-day paired US + Canada regional weather shadow results (`0` Open-Meteo quota used):

- **US NOAA/NWS (`35` resorts, `1,925` stored hours, `280` settled, `232` matched & paired `tempC` hours):**
  - Raw NWS grid MAE `2.51 °C` (`+1.13 °C` bias) → elevation-adjusted NWS MAE **`1.76 °C`** (`-0.22 °C` bias; `-0.75 °C` improvement from lapse adjustment).
  - Paired Open-Meteo MAE across the same `232` hours: **`1.47 °C`** (`91` NWS adjusted better / `138` worse / `3` tied).
- **Canada BC ECCC (`4` resorts, `120` stored hours, `28` settled, `15` matched & paired `tempC` hours across 3 temp-equipped BC resorts):**
  - Raw valley ECCC MAE `4.13 °C` (`+4.13 °C` bias) → elevation-adjusted ECCC MAE **`1.56 °C`** (`-1.18 °C` bias) vs paired Open-Meteo **`0.72 °C`** (`5` better / `10` worse).
  - Per-resort Day 1 breakdown: Whistler (`bc-86`) adjusted ECCC **`0.59 °C`** beat Open-Meteo `0.69 °C` (`5` hours); Fernie (`bc-52`) `0.89 °C` vs `0.44 °C`; Kicking Horse (`bc-34`, `1,413 m` Golden Valley→Caribou Creek inversion gap) `3.19 °C` vs `1.04 °C`.
- **Japan JMA (`4` resorts, `44` stored targets — `4` `daily_min_c`, `8` `daily_max_c`, `28` `pop_6h`, `4` `weather_code`):** Awaiting first completed JST day (`2026-12-09` settles after `2026-12-09T15:00Z`).
- **Morning depth anchoring & field-trial status:** The 12 newly wired depth resorts had already frozen their `2026-12-08` morning editions as `weather` before `69f2efb` deployed at `15:42Z`; their first live `station`-basis morning freezes occur on `2026-12-09` (`11:00–16:00Z`). Live RCR check confirmed Nakiska `BRONZE CHAIR: CLOSED` (stays unfeatured); Neon `reports` count remains `0`. Multi-day prospective shadow evidence continues accumulating while Open-Meteo remains the default weather feed.

#### December 9–15, 2026 7-day station anchoring & regional weather shadow scorecard

Read-only audit of `coverage.sqlite` and Neon (`2026-12-15T17:20Z`) confirmed steady-state station reliability and delivered the first full 7-day multi-region weather shadow comparison across all **`43 / 43`** station-backed resorts:

- **Morning depth anchoring (`2026-12-09`–`2026-12-15`, `38` depth-anchored resorts):**
  - **All 12 newly wired depth stations achieved `84 / 84` (`7/7` days each)** `station`-basis morning freezes (`ikon-asn-ajax`, `ikon-asn-hil`, `ikon-asn-btm`, `ikon-asn-sm`, `epic-fernie-alpine-resort-bc`, `ikon-svmr`, `ikon-bbm-ss`, `ikon-bbm-bm`, `epic-stowe-vt`, `ikon-str`, `epic-mount-snow-vt`, `ikon-loo`).
  - **Overall:** `37 / 38` depth-anchored resorts anchored (`36` at `7/7`, `ikon-snq` at `5/7` due to intermittent upstream `899:WA:SNTL`, and `june-ca` `CDEC MHP` still silent upstream).
  - **24h station poll health:** `43 / 43` resorts `poll-complete` (`86/86` polls, `0` errors).
- **7-day US NOAA/NWS weather shadow (`35` resorts, `2,133` paired hours):**
  - Raw NWS MAE `2.35 °C` (`+1.21 °C` bias) → elevation-adjusted NWS MAE **`1.64 °C`** (`-0.11 °C` bias) vs. paired Open-Meteo **`1.47 °C`** (`934` better / `1,180` worse / `19` tied).
- **7-day Canada BC ECCC weather shadow (`4` resorts, `3` temp-scored, `178` paired hours):**
  - Raw ECCC MAE `4.22 °C` (`+4.19 °C` bias) → elevation-adjusted ECCC MAE **`1.91 °C`** (`-1.11 °C` bias) vs. paired Open-Meteo **`1.77 °C`** (`82` better / `96` worse).
- **7-day Japan JMA weather shadow (`4` resorts, `28` matched `daily_max_c` days, `21` paired):**
  - Root-caused why `jma_weather_shadow` previously showed `0` matched days: Neon `station_observations` records `9` ski hours/day (`08:00–16:00 JST`), whereas `jma-weather-shadow.mjs` required `JMA_MIN_OBS_HOURS_PER_DAY = 18` for both `daily_min_c` and `daily_max_c`. Kept `>= 18` full-day hours for `daily_min_c` (since overnight lows fall outside ski hours) and added `JMA_MIN_DAYTIME_OBS_HOURS = 7` (`08:00–16:00 JST`) for `daily_max_c`.
  - Overall `daily_max_c` (`28` matched resort-days): JMA raw MAE `1.22 °C` (`+0.49 °C` bias) → elevation-adjusted **`0.91 °C`** (`-0.02 °C` bias).
  - Paired vs. Open-Meteo (`21` paired resort-days across Niseko, Rusutsu, Furano): JMA adjusted **`0.76 °C`** vs. Open-Meteo **`1.01 °C`** (`12` better / `9` worse) — Niseko **`0.39 °C`** vs. `1.14 °C` (`6/7`), Furano **`0.99 °C`** vs. `1.47 °C` (`5/7`), Rusutsu `0.91 °C` (raw `2.11 °C`) vs. **`0.41 °C`** (`1/7`); Zao Onsen `1.34 °C` over `7` unmatched days (`dailyMin` stays `0` matched days honestly).
- **Default feed decision & field-trial status:** Open-Meteo remains the default public weather feed (outperforming both US NWS and BC ECCC over 7 full days; Japan JMA `daily_max_c` is daily-only and not a drop-in hourly replacement). Live `fetchResortOperations('epic-nakiska-ab')` returned `null` (unverified/stale — Bronze stays unfeatured); Neon `reports` count remains `0`.

#### December 16, 2026 8-day follow-up (`19:20Z`)

- **Morning depth anchoring (`2026-12-09`–`2026-12-16`, `38` depth-anchored resorts):** All **12** newly wired depth stations hit **`96 / 96` (`8/8` days each)** `station`-basis freezes; overall `36/38` at `8/8`, `ikon-snq` recovered to `12.7 cm` at `18:00Z` (`6/8` days), and `june-ca` `CDEC MHP` resumed transmitting at `18:00Z` (`0 cm`, monitored alongside `846:CA:SNTL` at `30.48 cm`). 24h polls: **`125/125` publications `saved`**, **`86/86` station polls `poll-complete` (`43/43` resorts, `0` errors)**.
- **8-day Regional Weather Shadow vs. Paired Open-Meteo:**
  - **US NOAA/NWS (`35` resorts, `2,164` paired hours, `8` days):** Raw `2.40 °C` (`+1.41 °C` bias) → elev-adjusted **`1.64 °C`** (`+0.08 °C` bias) vs. paired Open-Meteo **`1.45 °C`** (`932` better / `1,217` worse / `15` tied).
  - **Canada BC ECCC (`3` temp resorts, `184` paired hours, `8` days):** Raw `4.23 °C` (`+4.20 °C` bias) → elev-adjusted **`2.00 °C`** (`-1.11 °C` bias) vs. paired Open-Meteo **`1.80 °C`** (`81` better / `103` worse).
  - **Japan JMA `daily_max_c` (`4` resorts, `28` matched days, `21` paired):** Raw `1.35 °C` (`+0.42 °C` bias) → elev-adjusted **`1.07 °C`** (`-0.09 °C` bias) overall; paired **`0.93 °C`** vs. Open-Meteo **`1.14 °C`** (`13` better / `8` worse — Niseko `0.59` vs. `1.21 °C` `6/7`, Furano `1.35` vs. `1.81 °C` `5/7`, Rusutsu `0.86` vs. `0.40 °C` `2/7`; Zao Onsen `1.49 °C` over `7` unmatched days).
- **Field trial & Nakiska:** `pnpm feedback:pipeline --summary` processed through `2026-12-15` (`264` resorts assessed, `newReports: 0`, Neon `reports: 0`, `status: waiting-for-evidence`). Live Nakiska RCR published `BRONZE CHAIR: OPEN`, unlocking promotion of `Bronze Chair · Sundance` (`docs/resort-map-coverage.md`). Open-Meteo remains the default public weather feed.

#### December 17, 2026 CDEC `MHP` sensor-fault guard & 9-day follow-up (`15:41Z`)

- **Root-caused & guarded `june-ca` CDEC `MHP` zero-depth fault (`server/station-observations.mjs` + `tests/openingDepth.test.mjs`):** Live CDEC `MHP` JSON confirmed snow pillow `SENSOR_NUM=3` (`SNOW WC`) holds a steady **`6.24 in` (`15.85 cm`) SWE** (`dataFlag: ' '`) and `SENSOR_NUM=4` (`AIR TEMP`) is healthy (`29–30 °F`), while ultrasonic `SENSOR_NUM=18` (`SNOW DP`) has failed since Dec 5 (`-183`/`-184 in`, `dataFlag: 'N'` on 96/121 hours) and emits spurious midday `0–1 in` (`0–2.54 cm`) readings with a blank `dataFlag`. Updated `regionalSnowStationUrl` for CDEC to fetch `SensorNums=3,4,18` (zero extra HTTP requests) and added a physics-grounded guard in `parseStationData` that rejects any CDEC `depthCm < sweCm` (when concurrent `sweCm >= 2.54 cm`) or near-zero spike (`<= 5.08 cm`) within `±6 h` of a severe negative ultrasonic fault (`<= -10 in`, excluding `-9999`). Live verification blocked `100%` of faulty `MHP` depths (`0` accepted, `55/55` `MHP` temps intact) while preserving `55/55` valid `YLP` depths & temps and genuine `0 cm` bare-ground readings.
- **9-day morning depth anchoring (`2026-12-09`–`2026-12-17`) & regional shadows:** All **12** newly wired depth stations hit **`108/108` (`9/9` days each)**; overall `36/38` at `9/9`, `ikon-snq` at `7/9`. US NWS (`2,181` paired hrs): `1.72 °C` adj vs. **`1.50 °C`** Open-Meteo; CA BC ECCC (`185`h): `2.02 °C` adj vs. **`1.77 °C`** Open-Meteo; JP JMA `daily_max_c` (`28`d / `21` paired): **`0.96 °C`** adj vs. `1.00 °C` Open-Meteo (`12` better / `9` worse). Open-Meteo stays default. `pnpm feedback:pipeline --summary` processed through `2026-12-16` (`264` resorts, `newReports: 0`, Neon `reports: 0`).

#### December 18, 2026 AWDB batch hardening & `MHP` guard live check (`08:11Z`)

- **USDA AWDB batch hardening (`server/station-observations.mjs` + `tests/openingDepth.test.mjs`):** Following transient Dec 17 morning AWDB gateway waves (`11:02Z` `403`/`404` and `15:16–15:59Z` `504`/timeout, followed by 16 straight hours with `0` errors), unified `fetchSnotelBatchReadings` and `collectStationObservations` on a shared `fetchAwdbTripletChunks` helper with polite `AWDB_HEADERS` (`User-Agent` + `Accept: application/json`), `200 ms` inter-chunk pacing (`SNOTEL_PACING_DELAY_MS`), single backed-off retry on transient `403`/`404` gateway hiccups (immediate abort on permanent `400`), cooldown before single-triplet fallback, and no redundant fallback on 1-triplet chunks.
- **`june-ca` `MHP` guard live confirmation:** `0` bogus `MHP` depth rows recorded in `depth_inputs` across the entire Dec 17 midday window since `646eb81` deployed (`2026-12-17T15:45Z`).
- **Rolling regional weather shadows (`08:11Z`) & field trial:** US NWS (`2,205` paired hrs): `1.84 °C` adj vs. **`1.55 °C`** Open-Meteo; CA BC ECCC (`189`h): `2.19 °C` adj vs. **`1.89 °C`** Open-Meteo; JP JMA `daily_max_c` (`28`d / `21` paired): **`0.96 °C`** adj vs. `1.00 °C` Open-Meteo (`12` better / `9` worse). Open-Meteo remains default; Neon `reports` count remains `0`.

#### January 2, 2027 full-fleet validation & delivery checkpoint (`04:48Z`)

- **Opening & station health (`2027-01-02T00:45Z` daily close):** **`55 / 55` timely openings** (`0` missed, `0` pending, `0` unmonitored), **`24,795` cumulative station observations** through `2027-01-02T04:00Z`. Pooled snow depth MAE **`4.09 cm`** vs. **`25.63 cm`** weather-only baseline (e.g. Heavenly `1.65` vs `25.01 cm`, Whistler `2.21` vs `68.11 cm`, Cypress `2.29` vs `158.52 cm`); pooled temperature MAE **`1.57 °C`** (matching Open-Meteo baseline).
- **7-day rolling regional weather shadows vs. paired Open-Meteo:**
  - **US NOAA/NWS (`35` resorts, `n=2,199` paired hrs):** `2.46 °C` raw → **`1.75 °C`** elev-adj vs. **`1.50 °C`** Open-Meteo (`935` better / `1,254` worse / `10` tied).
  - **Canada BC ECCC (`3` temp resorts, `n=189` paired hrs):** `2.47 °C` raw → `3.61 °C` elev-adj vs. **`3.07 °C`** Open-Meteo (`71` better / `117` worse / `1` tied).
  - **Japan JMA (`4` resorts, `n=28` daily max / `n=21` paired):** `1.42 °C` raw → `1.03 °C` adj overall; paired `1.15 °C` adj vs. **`0.86 °C`** Open-Meteo.
- **Field trial (`pnpm feedback:pipeline --summary`):** Processed through `2026-12-31` (`264` resorts assessed, `newReports: 0`, Neon `reports: 0`, `status: waiting-for-evidence`). Open-Meteo remains the default public weather feed.

