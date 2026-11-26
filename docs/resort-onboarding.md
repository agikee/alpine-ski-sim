# Add or refresh a ski resort

Copy a manifest to `config/resorts/<id>.json`. Keep the ID stable after sharing a link. Every manifest identifies the resort name, city or place, country, and pass memberships.

- A [playable resort manifest](../config/resorts/zao-onsen-jp.json) specifies the region, IANA time zone, base and summit coordinates and elevations, and the OpenStreetMap area IDs from the [OpenSkiData export](https://www.openskidata.org/).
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

## Operator status and grooming

A playable manifest can include `operations` with a `provider` (`vail`, `alterra`, or `reportpal`) and an HTTPS feed `url`. For a Vail feed, an optional `area` selects the operator's named trail area. `liftAliases` maps a modeled name to the operator name. `trailAliases` maps a modeled name to an array of operator names when a simulator trail spans several separately reported sections. See the [Heavenly manifest](../config/resorts/heavenly-tahoe.json).

The publisher matches names to the default modeled sector and accepts status updates up to one hour old. One confirmed closed section closes the combined trail. All sections must be reported open to show it as open. Ambiguous and missing names have unknown status. The shared engine uses confirmed grooming for the opening surface only when the report predates both 08:00 local time and the issued forecast. A feed's generic grooming designation cannot confirm what was groomed that day. Status expires independently of weather and currently applies to the default sector.

The first eight manifests cover Heavenly, Kirkwood, Northstar, Whistler Blackcomb, Cypress, Mammoth, June, and Palisades Tahoe. Replaying the available provider snapshots matched current items at the first five resorts. The Mammoth, June, and Palisades snapshots had aged individual statuses, and Whistler's snapshot did not match the default modeled lift. These fields remain unknown until a fresh matching row appears.

New publications also retain whole-resort status from the source, including Vail trail areas outside the default sector. The atlas matches names and aliases to its named runs and lifts and shows the resort-local observation time on a selected entry. It leaves duplicated or conflicting matches unverified and expires operator status independently of snow forecasts. Run `pnpm validate:coverage` to check the named atlas coverage after refreshing publications.

## Coverage and replay

The command prints the coverage report. Playable and undeclared entries write `config/resorts/reports/<id>.json`. Declared forecast-only entries write one record per ID in `config/resorts/reports/forecast-only.json`. It records a playable sector, a weather-only listing, or unavailable coverage. Check each dataset's status, provenance and snapshot separately. It flags forecasts older than four hours, observations older than 24 hours, and operator names that have no matching geometry. Operator openings and rider reports remain attributed evidence. The snow estimate continues to come from the shared engine.

The current replay includes all 238 destinations, with 12 playable resorts and 226 forecast-only destinations. It preserves the published atlas and terrain assets, registered profiles, validation stations and prior directory metadata. Zao and Furano rebuild their existing default areas from the atlas. The other playable resorts pin their existing authored simulation sectors. The terrain and forecast archives include provenance, and the maps retain their documented gaps.

```sh
pnpm resort:import config/resorts/*.json --snapshot tests/fixtures/resort-import/full-catalog
pnpm exec vitest run tests/resortImport.test.mjs
```

The importer accepts multiple manifest files or an array of manifests in one file. Batch runs extract the requested maps in one pass over the shared OpenSkiData exports and stage the generated catalog and reports together. The full-catalog fixture contains compact exports derived from the November 23 OpenSkiData capture and pinned point and alpine forecasts. Exports and terrain pins can use gzip. A single-resort import can use the same shared snapshot.

OpenSkiData extracts retain their original attribution and ODbL terms. Weather fixtures are dated Open-Meteo model output, and the operator name inventories are credited in the generated reports. [OpenSkiData attribution](https://www.openskidata.org/) · [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/) · [Open-Meteo terms](https://open-meteo.com/en/terms)
