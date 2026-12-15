# Add or refresh a ski resort

Restore a previously archived OpenSkiData snapshot to reuse the exact global areas, lifts and runs when adding a resort. The map capture date and original file digests are preserved. [Archive and restore commands](forecast-delivery.md#private-r2-storage)

Start with the [Epic and Ikon resort tracker](pass-resort-tracker.md) to find the destination, its individual ski areas, and the next edit. Use the stable ID in the [season roster](../config/pass-resorts.tsv) when adding a missing entry. A normal import updates the tracker alongside the catalog. Dry runs and staged imports leave the working tracker alone. For a new pass partner, add its season roster row after checking the pass operator’s terms and run `pnpm resort:tracker`.

Copy a manifest to `config/resorts/<id>.json`. Keep the ID stable after sharing a link. Every manifest identifies the resort name, city or place, country, and pass memberships.

- A [playable resort manifest](../config/resorts/zao-onsen-jp.json) specifies the region, IANA time zone, base and summit coordinates and elevations, and the source identifiers in the [OpenSkiData export](https://www.openskidata.org/). Use an OpenStreetMap area ID when available. For a ski area identified by Skimap.org alone, use its source ID, such as `skimap/510` for Breckenridge. Both resolve through the same export's explicit lift and trail memberships.
- A [forecast-only manifest](../config/resorts/forecast-only.json) specifies `kind: "forecast-only"` and a single `point` with `lat` and `lon`. Use `catalog.region` for destinations in a named ski region. The report records the time zone returned by Open-Meteo and checks it against `timeZone` when the manifest supplies one.

```sh
pnpm resort:import config/resorts/<id>.json --snapshot /path/to/dated-source-cache --capture
```

`--capture` creates a source cache on its first use and fetches the OpenSkiData exports for reuse across resorts. It also pins Open-Meteo responses for both elevations and for the directory forecast. It samples a Terrarium grid if the atlas needs relief and the cache has no complete grid. Start a fresh cache to refresh the dated exports. Keep the dated cache and omit `--capture` to replay a build completely offline. Use `--dry-run` with an existing cache for coverage without changes, or `--output /path/to/staging` to stage the generated files.

The importer writes the directory entry, resort profile, atlas, terrain, and sector registrations when the inputs qualify. The browser and forecast publisher use the same generated registration and shared snow engine. Forecast capture checks the inputs for onboarding. The scheduled publisher continues to provide current weather. A failed refresh with insufficient terrain keeps the existing playable resort available. Forecast-only entries remain searchable during a provider outage. The coverage report records the forecast status separately.

## Source snapshot

A pinned directory contains `snapshot.json` with `version: 1`, a UTC `asOf` time, and a `map` object with `capturedAt`, `source`, and `export` URL. `areas.geojson`, `runs.geojson` and `lifts.geojson` come from the same map export. Preserve the line-oriented GeoJSON format and upstream source IDs when extracting a smaller snapshot. Pins for an individual resort are named `<id>.<kind>.json`.

| Pin kind | Source and format |
| --- | --- |
| `forecast`, `point-weather` | Open-Meteo responses with `capturedAt` and `data`. A shared `point-weather.json` may store those directory responses keyed by resort ID. The forecast checks matching base and summit locations and elevations, a full ski day, and the prior overnight weather. The directory checks current weather and the three-day outlook. [Open-Meteo Forecast API](https://open-meteo.com/en/docs) |
| `local-terrain` | Optional higher-resolution dataset with `source` (HTTPS URL), `capturedAt`, optional `attribution`, and a `grid` matching the atlas origin. For example, use a local survey dataset where it covers the resort and apron. [GSI elevation tiles](https://maps.gsi.go.jp/help/use.html) |
| `terrarium` | Fallback grid with `capturedAt` and `grid`. The grid has `origin`, `cols`, `rows`, `step`, `margin` and base64-encoded signed 16-bit little-endian `elevations` in metres. Include a 768 m apron on each edge. [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) |
| `inventory` | Operator names with `capturedAt`, `sources` (URLs) and `listings` of `["run" or "lift", "official name", "area"]`. Use an empty area for whole-resort listings. |
| `observations` | Optional `observations` array. Every row specifies `kind` (`operator`, `station`, or `firsthand`), an HTTPS `source`, and a UTC `observedAt` timestamp. Keep measurements or notes with that evidence. |

The standard default sector uses a mapped lift and a rated run with mapped endpoints within 50 m horizontally and 20 m vertically of both lift stations. If useful terrain exists without an automatically qualifying pair, review the geometry and specify `map.defaultLiftId` and `map.defaultRunId` from the atlas. `map.coverageFile` references curated areas and transfer evidence, as used for Zao. `map.existingSector` keeps an authored simulation area when migrating an existing resort, as used for Cypress.

## Reviewed one-way courses

For a signed run that spans multiple mapped lines, record its course evidence in [reviewed courses](../config/reviewed-courses.json). Include the primary run and serving lift IDs, the operator’s named-course length and source, and a label, versioned geometry source and geographic endpoints for every section. The map bakers check that adjacent sections meet at the same geographic coordinate. A newer summit extension or base-piste extract can be pinned as longitude/latitude vertices with its original way version. Recheck the source nodes, trail names and junction elevations when refreshing the map. Label an unnamed continuation separately and identify where the ride ends.

Both map-import paths apply the pins after selecting the default lift area. The manifest importer includes section lengths and terminal gaps in its coverage report for reviewed courses with terrain. Inspect the source way geometry and operator diagram together before adding a connection. The replay uses the same selected descent as the skier-facing app.

```sh
pnpm validate:resort-laps --courses kr-phoenix-pyeongchang ikon-mnyp
pnpm validate:resort-laps --courses --geometry-only --all
```

The first command starts one and eight riders on each course, checks nine ordered checkpoints and measures the finish position. The second reports which resorts have reviewed courses. Report any gaps to gondola boarding separately from the length a skier can ride. [Two worked course reviews](resort-map-coverage.md#pyeongchang-course-scorecards--november-30-2026)

## Operator status and grooming

A playable manifest can include `operations` with a `provider` (`vail`, `alterra`, `reportpal`, or `copper`) and an HTTPS feed `url`. Set `statusPageUrl` when the operator has a separate skier-facing status page. For a Vail feed, an optional `area` selects the operator's named trail area. `liftAliases` maps a modeled name to the operator name. `trailAliases` maps a modeled name to an array of operator names when a simulator trail spans several separately reported sections. See the [Heavenly manifest](../config/resorts/heavenly-tahoe.json).

During `--capture`, the importer uses the operator feed configured in the manifest to create a missing winter inventory pin. A first-time provider error appears in the coverage report. If a refresh fails after the resort already has a verified inventory, the importer preserves the existing assets. A saved pin can be replayed offline. The atlas also reads lift durations when OpenSkiData supplies seconds for a single lift line. It labels those times as mapped estimates. A curated operator or recorded duration takes precedence. For missing ride times a coverage file can supply `nominalRideEstimates.sourceUrl` and `secondsByLift` keyed by mapped lift ID. The importer uses an estimate only when a mapped or curated duration is unavailable. The atlas links the estimate to its source. [Washington example and assumptions](resort-map-coverage.md#washington-cascades)

Copper’s winter feed has an update timestamp on each row. The publisher checks that timestamp and the resort-local date before using an opening or closure. Beaver Creek’s winter map supplements the opening-day operator inventory with trail and lift names. Its labels supply map coverage only. [Copper operator report](https://www.coppercolorado.com/the-mountain/trail-lift-info/winter-trail-report/) · [Beaver Creek operator map](https://grooming.lumiplan.pro/beaver-creek-grooming-map.pdf)

The publisher matches names to the default modeled sector and accepts status updates up to one hour old. One confirmed closed section closes the combined trail. All sections must be reported open to show it as open. Ambiguous and missing names have unknown status. The shared engine uses confirmed grooming for the opening surface only when the report predates both 08:00 local time and the issued forecast. A feed's generic grooming designation cannot confirm what was groomed that day. Status expires independently of weather and currently applies to the default sector.

The first eight manifests cover Heavenly, Kirkwood, Northstar, Whistler Blackcomb, Cypress, Mammoth, June, and Palisades Tahoe. Replaying the available provider snapshots matched current items at the first five resorts. The Mammoth, June, and Palisades snapshots had aged individual statuses, and Whistler's snapshot did not match the default modeled lift. These fields remain unknown until a fresh matching row appears.

New publications also retain whole-resort status from the source, including Vail trail areas outside the default sector. The atlas matches names and aliases to its named runs and lifts and shows the resort-local observation time on a selected entry. It leaves duplicated or conflicting matches unverified and expires operator status independently of snow forecasts. Run `pnpm validate:coverage` to check the named atlas coverage after refreshing publications.

### Vail status availability

The November 26 review covered six Vail resorts, Heavenly, Kirkwood, Northstar, Whistler Blackcomb, Breckenridge and Keystone. On November 26, 2026 the publisher received HTTP 200 error pages at both 09:30 and 13:27 California time. The afternoon check found zero timestamped matches for 149 named mapped lifts and 933 named mapped trails. A separate check of each resort’s public snow report also yielded no usable named observations. An unavailable report leaves operating status unknown.

The map links an unverified run or lift to that resort’s own status page. The day plan offers the same link and a second option, My Epic, including when using simulated weather. Vail’s public help identifies those two channels. We found no documented free feed for the publisher that supplied current named status across these six resorts. Whistler’s daily bulletin directs skiers to its website or app for the individual groomed runs. [Vail guest guidance](https://vail.zendesk.com/hc/en-us/articles/10715953865371-Which-base-areas-and-trails-are-open) · [My Epic](https://www.epicpass.com/app.aspx) · [Whistler bulletin](https://secure.whistlerblackcomb.com/TomPDF/Default.aspx?Season=1&Type=bg)

Whistler also publishes a separate map for uphill routes and terrain zones. Its open and closed colors apply to those features. A downhill trail that crosses a zone still needs its own status. [Whistler terrain status map](https://whistlerblackcombterrainmap.com/)

Mountain News and SnoCountry both document paid API access. Mountain News documents named lift statuses. Verifying coverage would require a sample for the six resorts with source timestamps and trail names that can be matched to the map. Resort-wide open counts alone cannot identify which route a skier can take. [Mountain News Partner API](https://partner.docs.onthesnow.com/) · [Mountain News snow report schema](https://partner.docs.onthesnow.com/api-reference/ski-resort-snowreport-api) · [SnoCountry feed](https://feeds.snocountry.net/)

## Coverage and replay

The command prints the coverage report. Playable and undeclared entries write `config/resorts/reports/<id>.json`. Declared forecast-only entries write one record per ID in `config/resorts/reports/forecast-only.json`. It records a playable sector, a weather-only listing, or unavailable coverage. Check each dataset's status, provenance and snapshot separately. It flags forecasts older than four hours, observations older than 24 hours, and operator names that have no matching geometry. Operator openings and rider reports remain attributed evidence. The snow estimate continues to come from the shared engine.

As of November 30 the local catalog and release candidate contain 287 entries. Of those, 264 have their own map and 3D terrain, four link directly to a named Niseko sector, 18 open a choice of member areas, and S-chanf has a terrain guide with the official Bügls winter-sports zone and Swiss elevation data. Some entries share terrain within a ski domain. The 55 curated maps and the 209 additional mapped areas use the same simulator. All 151 destinations in the season roster have terrain available directly or through a member. [Season tracker](pass-resort-tracker.md)

Run `pnpm validate:map-alignment` after adding or replacing maps. It opens every selectable line, registers it against both lift terminals and compares the displayed downhill path or lift cable to the source within one metre. Pass resort IDs to check a subset. Operator map comparisons and route-completion replays measure different things. A terrain-only entry can use a local relief package when the ski area is documented but the trail and lift paths are unavailable. The Swiss example rebuilds with `python scripts/bake-terrain-guide.py ikon-stmz-s-chanf` (rasterio and shapely). [Alignment review](resort-map-alignment.md)


The import replay test rebuilds the directory, reports and curated maps from the dated snapshots and checks a second import for identical output. The mapped-area checks verify the selected trail, terrain, sector and roster coverage. Run the rider replay when changing a featured return.

```sh
pnpm resort:import config/resorts/epic-breckenridge-co.json config/resorts/ikon-wp.json --snapshot tests/fixtures/resort-import/colorado --dry-run
pnpm resort:import config/resorts/epic-keystone-co.json --snapshot tests/fixtures/resort-import/keystone --dry-run
pnpm resort:import config/resorts/ikon-bri.json config/resorts/ikon-sol.json --snapshot tests/fixtures/resort-import/utah --dry-run
pnpm resort:import config/resorts/epic-vail-co.json config/resorts/ikon-aba.json --snapshot tests/fixtures/resort-import/vail-arapahoe --dry-run
pnpm resort:import config/resorts/epic-beaver-creek-co.json config/resorts/ikon-cop.json config/resorts/ikon-sb.json --snapshot tests/fixtures/resort-import/rockies --dry-run
pnpm resort:import config/resorts/epic-stevens-pass-wa.json config/resorts/ikon-crm.json --snapshot tests/fixtures/resort-import/cascades --dry-run
pnpm validate:resort-laps epic-stevens-pass-wa ikon-crm
pnpm validate:resort-laps epic-beaver-creek-co ikon-cop ikon-sb
pnpm validate:resort-laps epic-breckenridge-co ikon-wp epic-keystone-co ikon-bri ikon-sol epic-vail-co ikon-aba
pnpm exec vitest run tests/resortImport.test.mjs
```

The importer accepts multiple manifest files or an array of manifests in one file. Batch runs extract the requested maps in one pass over the shared OpenSkiData exports and stage the generated catalog and reports together. The full-catalog fixture contains compact exports derived from the November 23 OpenSkiData capture and pinned point and alpine forecasts. Exports and terrain pins can use gzip. A single-resort import can use the same shared snapshot.

OpenSkiData extracts retain their original attribution and ODbL terms. Weather fixtures are dated Open-Meteo model output, and the operator name inventories are credited in the generated reports. [OpenSkiData attribution](https://www.openskidata.org/) · [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/) · [Open-Meteo terms](https://open-meteo.com/en/terms)

### Promoting a directory destination

1. Preserve the directory ID and point. Stage a playable manifest with a distinct base and upper-mountain weather point, the resort clock, and a dated winter inventory. A station needs a documented location, elevation, measurement type, and clock.
2. Compare named trails and lifts with the operator inventory for each mountain area. Pick a rated descent with surveyed access at both stations. Run the lap audit with one rider and then eight. It checks both terminal gaps and actual re-entry to the same lift queue after skiing. Use `returnToLift: true` on a named area when riders should follow its primary run back to the starting chair. The audit then requires every rider to return on the named run. Keep any failed lap out of the curated areas.
3. Move the destination out of the forecast-only manifest when its playable import qualifies. Verify the region shortcut, original resort link, area shown in the planner, local day and first-issued forecast capture. Run the build, unit, and browser tests. Check operator freshness separately during the local polling window.
4. Record map, terrain, lazy-loaded sector, forecast edition and validation archive sizes along with provider calls for the batch. Use these figures and nearby station coverage to prioritize the next resorts. [Colorado results](resort-map-coverage.md#colorado-pilot)


### Importing a regional batch

A manifest array can be passed anywhere the importer accepts a manifest. Extract the participating ski-area memberships from a dated OpenSkiData snapshot and stage the entire batch in one directory. The following commands use `$SNAPSHOT` for the restored source directory and `$BATCH` for a JSON array of playable candidates.

```sh
python3 scripts/extract-resort-snapshot.py --snapshot "$SNAPSHOT" --output ops/candidate-pins "$BATCH"
pnpm resort:import "$BATCH" --snapshot ops/candidate-pins --capture --output ops/candidate-stage
pnpm validate:resort-laps --staged ops/candidate-stage
```

The lap audit loads the staged profiles, elevation grids and maps. It reports actual queue returns, the chosen run, number of trails in the scene, station gaps and chair travel time. Select a useful default scene and remove failed alternatives before replaying locally. The extractor keeps geometry and durable source identifiers, handles ski areas with shared features and requires a new output directory. The November regional batch and Canadian Rockies fixtures replay offline.

ReportPal manifests can specify exact `operations.areaNames` when one board spans independently playable mountains. RCR uses the published winter name tables for inventory and the separate lift-board timestamp for current lift status. A grooming or snow bulletin cannot establish a trail opening. See the [regional results and queued gaps](resort-map-coverage.md#north-american-regional-expansion).

### Finding a lift return across several named trails

Run the candidate search against a compact regional map snapshot and the resort's winter inventory. It follows directed, rated trail lines within the requested ski-area memberships. A trail change needs a shared source vertex. The output includes each component, clipped endpoints in atlas coordinates, station gaps and available map timing. A missing lift time can be supplied from the operator's dated inventory or a documented nominal source.

```sh
python3 scripts/discover-resort-laps.py --snapshot tests/fixtures/resort-import/connected --lift "Lowell Thomas Express" config/resorts/ikon-trb.json
```

An area's optional `descent` provides a stable itinerary ID, display name and ordered `sections`. Each section names the surveyed `runId` and optional `from` and `to` vertices. The importer checks that the unrounded source coordinates actually meet, even if the displayed map would round two different positions onto the same metre. The scene follows the full trace and uses the hardest component's rating. The component trail IDs remain available in the atlas. Supply all component names in the operator aliases for a composite course. Any reported closure closes the course. An open course requires current, open reports for every component.

Use `pnpm validate:resort-laps --staged <directory>` before recording a featured lap. The audit checks terrain separation at both stations, the sourced chair time and a full ski-and-requeue cycle for one and eight riders. For section-based routes, every rider must cross the quarter, halfway and three-quarter points in order inside the trail corridor. A replay normally allows 25 simulated minutes. A longer mapped route can use its nominal chair time, two minutes at the stations and the line length at 3 m/s, up to one hour. Every rider on a lap exceeding 25 minutes must also cross all three checkpoints. Record measured elapsed time separately from field-verified descent times. A short walk at the bottom can connect a verified trail endpoint to the rendered queue when the surveyed station meets the 50 m horizontal and 20 m vertical limits.

## Adding a mapped downhill area

A pass destination can open a single mountain, a named sector on another mountain, or a choice of member areas. Give each directory entry its season-roster ID. The directory import verifies its point weather. The mapped-area process adds 3D terrain and on-demand alpine forecasts. The scheduled operator-backed cohort has separate admission and audit requirements.

1. Import the directory manifest with `pnpm resort:import`. In `config/mapped-resorts.json`, record the reviewed OpenSkiData area IDs from the pinned release and the IANA time zone. For villages sharing a ski domain, identify a local lift by name. Record membership links for umbrella destinations. An entry with insufficient geometry can keep its forecast and a source-backed explanation under `unmapped`.
2. Rebuild from the archived export. The map uses actual downhill centerlines and station locations. Neighboring-area sections must have explicit source feature IDs and a documented connection. The terrain command fetches public AWS Terrarium tiles for changed extents. Existing complete grids are reusable offline.
3. Run the route search against the original coordinates. Test candidate returns in the shared rider engine. After a route passes, copy the successful `passed` definition from its result into `config/mapped-returns.json` and rebuild the maps and default sectors. A manually reviewed station access can use at most 50 m of a real mapped downhill line with at most 20 m of elevation change. A return must also meet the terminal tolerances at both ends and pass the solo and eight-rider replays.
4. Verify the final map, shared URL, selector and forecast. The tracker labels a rated descent separately when the return has insufficient evidence. A passing rider test measures simulator connectivity. Field reports and held-out observations measure snow-condition accuracy.

```sh
python3 scripts/bake-mapped-areas.py "$ARCHIVE_DIR" --save-features "$REPLAY_DIR/raw"
node scripts/bake-mapped-relief.mjs
pnpm resort:mapped
python3 scripts/discover-mapped-returns.py "$REPLAY_DIR/raw" "$REPLAY_DIR/candidates.json"
node --experimental-transform-types scripts/certify-mapped-returns.mjs "$REPLAY_DIR/candidates.json" "$REPLAY_DIR/results"
# After recording a passing route definition, rebuild the local app assets.
python3 scripts/bake-mapped-areas.py "$ARCHIVE_DIR" --cache "$REPLAY_DIR/raw"
pnpm resort:mapped
pnpm validate:mapped
pnpm validate:resort-laps <resort-id>
pnpm resort:tracker
```

For a new map snapshot, review identities and route definitions against that release, regenerate its feature cache, and refresh terrain if required. The full export stays in the private archive. The browser downloads the selected sector, then loads its atlas and relief when needed. [Pass tracker](pass-resort-tracker.md) · [OpenSkiData](https://www.openskidata.org/) · [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)

### Review missing pistes and operator course specifications

Run `python3 scripts/audit-unassigned-pistes.py "$ARCHIVE_DIR" docs/unassigned-piste-review.csv --pins /tmp/piste-membership.json` against the complete archived run and lift exports. Review changes against `config/piste-membership.json` before adopting new pins. The first pass finds unassigned ways and the second checks their endpoints against the original survey vertices and the actual resort package. The importer rechecks both endpoints, elevations, bounds and the local operator inventory when replaying a pin. One end may use an exact station match to a named lift. Other candidates stay in the review queue.

For an operator course sheet, add a dated file under `config/piste-surveys/` with its exact source, map release, published lengths, vertical drops and ratings. Bind only identified OSM ways in course order. Omit the vertical drop when the operator supplies only length and rating. Unmatched listings remain searchable. Revised lines include the OSM version and actual geographic vertices. Rebuild the affected atlas, relief and default sector, then use `pnpm validate:map-alignment --pistes docs/operator-piste-comparison.csv` for the signed-course comparison. Compare each operator length with the named segments only. A documented continuation contributes to the playable ride distance separately. Use `config/reviewed-courses.json` for measured descents. Use `config/reviewed-returns.json` for additional tested lift returns, with source links, the reviewed map edition and fingerprints of the lift and piste paths. Both import routes apply these pins only when the source geometry matches. Verify the terrain and replay at least one solo and one group cohort after changing a pin. Export the catalog return results with `pnpm validate:resort-laps --all --declared --csv docs/resort-return-replays.csv`. Use `--crowd 16` to add a 16-rider cohort.

### South Korea

The Korean directory covers the 12 resorts in Korea Tourism Organization’s winter 2026/27 guide, plus Eden Valley in Yangsan, whose operator published season pass terms. Each entry has an English and Korean name, a province, a Seoul-time weather point and its own playable map. Mona Yongpyong keeps its existing Ikon ID. [Directory manifest](../config/resorts/south-korea.json) · [Korea Tourism Organization](https://english.visitkorea.or.kr/svc/contents/contentsView.do?vcontsId=1596063) · [Eden Valley operator](https://golf.edenvalley.co.kr/Terms_of_Use.asp)

| Featured route coverage | Resorts |
| --- | --- |
| Solo and eight-rider lift return passed | Alpensia, Eden Valley, High1, Jisan Forest, Mona Yongpyong, Muju Deogyusan, Oak Valley, Phoenix Pyeongchang, Vivaldi Park |
| Mapped descent with an unverified lift return | Elysian Gangchon, Konjiam, O2, Welli Hilli Park |

Three maps needed a rating for an existing downhill line. At Konjiam the operator diagram identifies ThinQ 1 by its junction with ixi-O, and the outer ThinQ 2 line continues onto ixi-O. The combined line uses its hardest section’s intermediate rating. At O2, Happy’s winding branch ends at the ski-house base. Its mapped 387 m drop matches the operator’s 388 m. At Welli Hilli the mapped halfpipe matches the operator’s advanced D2 superpipe. Most of that resort’s other runs are mapped as outlines. Each reviewed line keeps its operator source in the atlas. Recheck these matches when refreshing the source snapshot. [Konjiam slope diagram](https://m.konjiamresort.co.kr/ski/skiLift.dev) · [O2 slope guide](https://www.o2resort.com/SKI/slope.jsp) · [O2 trail ratings](https://www.o2resort.com/SKI/slopeOpen.jsp) · [Welli Hilli slope guide](https://mapi.wellihillipark.com/webpage/ski/ski02.asp)

Both Python map commands accept `--resorts <id> ...` for a partial rebuild against the pinned release. The Korean maps use the shared on-demand forecast service locally. The public build includes their terrain and simulated weather presets. Current lift openings and grooming require separate operator evidence.

## Return-route checks

Each playable import records a `returnRoutes` section in its coverage report. The map baker runs the same checks for on-demand resorts. Both use the terrain heights, mapped lift terminals and downhill trail line. Composite descents also need connected source sections in travel order. A declared return with broken geometry fails publication of the local package. Exploratory descents can remain playable with their gaps recorded. A map without a declared return has status `untested`, even when one of its exploratory routes happens to reach a lift.

```sh
pnpm validate:resort-laps --all --geometry-only
pnpm validate:resort-laps --declared --staged /path/to/staged-import
pnpm validate:resort-laps --public --diagnostics
pnpm validate:resort-laps furano-jp niseko-jp --diagnostics --crowd 32
```

CI discovers changed atlas and elevation-grid files on pushes and pull requests, then replays their declared returns. Each rider must pass the named trail checkpoints in order and physically enter the intended queue. The audit measures arrival before the chair places a rider into a queue slot. Diagnostics include the route taken, alternate queues, skipped approaches, stalls and wall time. A stall means at least 120 simulated seconds within 15 metres after unloading. The `--public` replay targets the 32-map published cohort. Use `--all` for the full catalog in the next release. The cohort includes exploratory areas, so its full rider replay can report unresolved returns. [Routing results and unresolved connections](rider-routing.md)

### Japan operator lift and trail status audit (2026-12-06 JST)

All four Japanese resorts were audited during live JST ski hours on `2026-12-06` (`~15:35–16:00 JST`), checking `robots.txt`, HTTP accessibility, explicit operator timestamps, and mapped lift/trail name coverage against each resort's default sector and whole-resort atlas. Unmatched or stale rows remain visibly unverified; daily grooming is never inferred without an independently timestamped daily grooming report.

| Resort | Host & `robots.txt` | Audited endpoint / page | Timestamp semantics | Mapped coverage | Disposition |
| --- | --- | --- | --- | --- | --- |
| **Rusutsu** (`rusutsu-jp`) | `rusutsu.com` (`200`, only `/wp-admin/` disallowed) | `https://rusutsu.com/assets/partial/ajax/trail-and-lift/get-front.php` (`HTTP 200`, JSON) | `other.update` Unix seconds updated every ~10–15 min during ski hours (e.g. `15:54:12 JST`, fresh within 60 min); lift hours in `sh`/`sm`/`eh`/`em` | 18 operator lifts → 28/28 atlas lifts & 3/3 sector lifts; 53 alpine/park trails → 40/42 atlas runs & 10/10 sector runs | **Integrated (`rusutsu`)** + official status page `https://rusutsu.com/en/lift-and-trail-status/` |
| **Niseko United** (`niseko-jp`) | `www.niseko.ne.jp` & `web-api.yukiyama.biz` (no disallow; embedded by Niseko's official lift status page) | `https://web-api.yukiyama.biz/web-api/latest-facility/backward` (`HTTP 200`, JSON for `areaIds: [390, 379, 394, 393]`, `facilityType=lift\|course`) | Per-item ISO UTC `updateDate` (like Copper: each lift/course must individually be same JST date and `<= 60 min` old; fresh changes never refresh stale items; `groomed` flag lacks a daily timestamp and is ignored) | 27 operator lifts → 28/30 named atlas lifts & 2/2 sector lifts; 95 course rows (62 named) → 61 named atlas runs & 8/8 named sector runs (when fresh) | **Integrated (`yukiyama`)** + official status page `https://www.niseko.ne.jp/en/niseko-lift-status/` |
| **Furano** (`furano-jp`) | `www.princehotels.co.jp` is Incapsula anti-bot gated (not bypassed); `www.princehotels.com` (`200`, allowed) links to `furapuri.com/ski/` (`robots.txt` `404`) | `https://furapuri.com/ski/data.json` (`HTTP 200`, JSON) | Payload `info.data` has date only (`2026年12月6日(日)`), no in-payload time-of-day timestamp; HTTP `Last-Modified` (`13:25:43 JST`) was > 2.5 h stale; `courses[]` uses unlabelled SVG path codes (`A1-1`, `B1-2`) | 11 named lifts (`lgrs`); 49 unnamed course path codes (`courses`) | **Unverified — official status page link fallback** (`officialStatusPageUrl: https://furapuri.com/ski/`) |
| **Zao Onsen** (`zao-onsen-jp`) | `zaomountainresort.com` (`200`, only `/wp-admin/` disallowed) | `https://zaomountainresort.com/ropeway-lift-information/` & `/course-gelande-infomation/` (`HTTP 200`, HTML + embedded `ropewayData` JSON) | Zero update timestamp in HTML or `Last-Modified` header (WP REST `modified` is `2025-01-03`); `/ski/` timestamps (`2026/12/06 06:46`) cover area weather/snow depth only, not lift/trail status | 26 undated lifts in `ropewayData` | **Unverified — official status page link fallback** (`officialStatusPageUrl: https://zaomountainresort.com/ropeway-lift-information/`) |

Published editions automatically record operator status coverage into the local opening journal (`operator_status_coverage`) and surface per-resort status summaries in `dailyValidation` / `dailyScorecard` alongside `publishedAccuracyCoverage` (`pnpm validate:coverage`).

### North American non-Vail operator status & alias audit (2026-12-08)

All 35 non-Vail North American scheduled operator feeds (`17` Alterra, `10` ReportPal, `4` Aspen, `3` RCR, `1` Copper) were live-audited during December 8 operating hours (`~16:00Z`, `08:00 PST / 09:00 MST / 11:00 EST`) to separate genuine parser or alias gaps from upstream staleness, undated boards, and early-season closures. Strict `<= 60 min` same-day freshness and per-item timestamp verification were preserved without weakening.

| Provider | Live HTTP & freshness findings (`2026-12-08T16:01Z`) | Engineering fixes applied | Honest unverified / stale dispositions |
| --- | --- | --- | --- |
| **Alterra** (`17` resorts via `mtnpowder.com/feed`) | All `17/17` return `HTTP 200` JSON with current `LastUpdate`, but individual lift/trail `UpdateDate` only advances when a resort edits that item. At `16:01Z`: **3** had `<60 min` lifts (`mammoth-ca` 1L, `ikon-bbm-bm` 3L, `ikon-bbm-ss` 2L); **2** updated earlier today and legitimately aged past 60 min (`ikon-wp` 26L @ `05:02 MST` / 172T @ `07:50 MST`; `ikon-trb` 3L @ `05:10 EST` / 17T @ `05:20 EST`); **12** had prior-day or off-season `UpdateDate` (`palisades-tahoe`, `ikon-sol`, `ikon-aba`, `ikon-sb`, `ikon-crm`, `ikon-str`, `ikon-sug`, `ikon-szm`, `ikon-svmr`, `june-ca`, `ikon-blm`, `ikon-sno`). Full shared feed (`ikon-szm`, `ikon-svmr`) returns `2.25 MB` in `~0.7 s`. | Updated `readAlterra` in `server/resort-operations.mjs` to extract resort-local weekday `Hours[weekday].Open` / `Close` on fresh lifts (fixing `hours: undefined` across all 17 Alterra feeds). Added verified `trailAliases` for `mammoth-ca` (`Mambo` → `Mambo (Upper)` + `Mambo (Lower)`) and `ikon-szm` (`Bud's Chute` → `Bud's Chute (B)`). | Items whose own `UpdateDate` is `> 60 min` old remain strictly `unverified`; `LastUpdate` never refreshes stale individual items. |
| **ReportPal** (`10` resorts) | All `10/10` return `HTTP 200` JSON. **6** updated today (`ikon-big`, `ikon-srv`, `ikon-bri`, `ikon-bmr`, `ikon-loo`, `ikon-slf`); `ikon-srv` showed `37` lift keys (19 feed + 18 aliases) and `0` trails at `16:00Z` because `liftsUpdated` (`15:09Z`) was fresh while `trailsUpdated` (`14:04Z`) exceeded 60 min. **4** were genuinely stale (`cypress-bc` `Dec 7 23:46Z`, `ikon-bhr` `Nov 25`, `ikon-snq` / `ikon-snq-alp` lifts `Nov 30` / trails `Dec 7`). | Added 7 verified 1:1 aliases across 6 manifests: `cypress-bc` composite `Upper Bowen → Bowen Face → Lower Bowen → Collins`, `ikon-bri` (`Snake Creek Access` → `Racecourse (Snake Creek Access)`), `ikon-bhr` (`The Gultch` → `The Gulch`), `ikon-big` (`Steep & Deep` → `Steep and Deep`), `ikon-slf` (`L. Narrow Gauge` → `Lower Narrow Gauge`), and `ikon-snq-alp` (`Saint Bernard` → `St. Bernard Chair`, `Lower Internationale` → `Lower International`). | Stale lift or trail timestamps (`> 60 min`) remain excluded independently. |
| **Copper** (`1` resort, `ikon-cop`) | `HTTP 200` JSON (`23` winter lifts, `166` winter trails); max `updated` was `2026-12-05T14:42Z` (lifts) and `2026-12-07T13:32Z` (trails) — zero items updated today yet. | Extended `clockHour` and `readCopper` to parse Copper's compact lift hours (`"9A-4P"`, `"9A-3:30P"`, `"11A-5PM"`) on fresh lifts. | Stays `unverified` until Copper updates today's per-item Unix timestamps within `60 min`. |
| **Aspen** (`4` resorts, `ikon-asn-{ajax,hil,btm,sm}`) | All `4/4` `/AspenSnowmass/LiftStatus/Feed` endpoints return `HTTP 200` JSON with `lastUpdated: null`, and `/Grooming/Feed` has no timestamp field. (`/SnowReport/Feed` carries base snow depth only, no per-lift status.) | None needed (`readAspen` already parses time-zoned `lastUpdated` + `hoursOfOperation` when populated). | Kept strictly `unverified` while `lastUpdated` is `null`. |
| **RCR** (`3` resorts) | All `3/3` return `HTTP 200` JS fragments: `epic-fernie-alpine-resort-bc` (`LiftsSaveDate: APRIL 12, 2026 | 4:00pm`), `epic-kicking-horse-bc` (`LiftsSaveDate: APRIL 23, 2026 | 10:05am`), and `epic-nakiska-ab` (`LiftsSaveDate: "Dec 8, 2026  "` — date only without clock time; `TodaySaveDate: "DECEMBER 8, 2026 | 4:57am"` is the separate snow bulletin clock). All primary lift names already match (`White Pass Quad`, `Stairway to Heaven`, `Gold Chair`). | None (added regression test confirming date-only Nakiska `LiftsSaveDate` stays `unverified`). | Fernie & Kicking Horse are genuinely stale/pre-opening; Nakiska omits a lift-board clock time and stays honestly `unverified`. |

#### December 15, 2026 peak-ski-hours live follow-up (`19:45Z` / `11:45 PT` / `12:45 MT` / `14:45 ET`)

Re-audited all `35` non-Vail North American operator feeds live (`17` Alterra, `10` ReportPal, `4` Aspen, `3` RCR, `1` Copper): `35/35` returned `HTTP 200` with **`0` parser/fetch errors**. Six feeds had `<= 60 min` same-day verified updates (`ikon-big`, `ikon-crm`, `ikon-sug`, `ikon-szm`, `ikon-wp`, `ikon-cop`). Raw timestamp inspection confirmed strict `<= 60 min` per-item freshness is working as designed: Winter Park (`ikon-wp`, `LastUpdate: 2026-12-15T12:45:03-0700`, `11/26` lifts open) stamps individual lifts at morning opening (`05:08 MST`), Copper (`ikon-cop`, `13/23` lifts open) does not bump per-lift `updated` daily, and Nakiska (`skircr.com/nakiska/conditions/`) still omits Bronze Chair (`has Bronze: false`, stays unfeatured). No freshness rules were relaxed.
