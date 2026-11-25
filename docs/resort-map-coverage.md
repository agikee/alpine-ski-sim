# Resort map coverage

The November 23, 2026 snapshot combines resort-wide downhill geometry with names from each operator’s winter inventory. Open **Trail map → Whole resort**, find a lift or run, and choose **Simulate this area** to load its terrain. A *Resort list* entry is searchable and links to the official map. Its geometry could be missing or recorded under a different name.

| Resort | Mapped run and park names | Mapped lift lines | Operator-listed names without a map match¹ |
| --- | ---: | ---: | ---: |
| Heavenly | 102 | 27 | 62 |
| Palisades Tahoe, including Alpine Meadows | 189 | 44 | 166 |
| Kirkwood | 57 | 13 | 53 |
| Northstar | 91 | 20 | 29 |
| Mammoth | 114 | 28 | 127 |
| June Mountain | 31 | 7 | 14 |
| Whistler Blackcomb | 416 | 36 | 144 |
| Cypress | 51 | 7 | 26 |
| Niseko United | 69 | 29 | 11 |
| Rusutsu | 27 | 18 | 25 |
| Furano | 22 | 10 | 21 |
| Zao Onsen | 18 | 35 | 15 |
| **Total** | **1,187** | **274** | **693** |

¹ Includes runs and lifts. The directory matches normalized names and unambiguous aliases. Operators can count several mapped sections as one signed trail, name upper and lower lift stages separately, or use a different name. These counts measure map and directory coverage. Each resort’s operator source URLs are recorded in its JSON under `sources`.

**Simulation coverage.** The snapshot contains 1,696 rated downhill centerlines eligible for simulation. Selecting one loads its traced line, nearby terrain, and a geographically nearby lift into the shared engine. Selecting a lift centers the area on that installation and nearby runs. Proximity alone does not establish a continuous ski route. Piste polygons, parks, and unrated traces can be explored on the map. The planner and feedback workflow use each resort’s default planning area. The map colors runs when a prediction is available for the active area. Opening status comes from the operator.

**Sources.** The map database derives from OpenSkiData / OpenSkiMap, © OpenStreetMap contributors, Skimap.org, Who’s On First, and © Mapterhorn. The adapted map geometry is available under the Open Database License. Relief uses Terrarium elevation tiles sampled at 32 m intervals. [OpenSkiData and attribution](https://www.openskidata.org/) · [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/) · [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)

## Japanese mountain areas

Each area opens a local terrain scene around the lift below. The whole-resort map includes the surrounding runs, lifts and connectors. Counts are operator entries matched to map geometry, including named areas where available. Several lines can belong to one entry. A shared name such as Furano's Beginner Zone is counted in both of its areas below and once in the directory above.

| Resort and area | Simulation lift | Runs and ski areas matched | Lifts matched |
| --- | --- | ---: | ---: |
| Niseko · Grand Hirafu | Ace Family Quad | 17/21 | 9/10 |
| Niseko · Hanazono | Hanazono Quad No. 3 | 11/12 | 4/4 |
| Niseko · Niseko Village | Banzai Chair | 27/29 | 7/9 |
| Niseko · Annupuri | Jumbo Pair No. 3 | 12/13 | 6/6 |
| Furano · Furano Zone | Downhill Romance No. 2 | 5/14 | 5/6 |
| Furano · Kitanomine Zone | Kitanomine Swift No. 1 | 4/14 | 4/5 |
| Furano · Premium Zone | — | 0/1 | — |
| Zao · Uwanodai | Sunrise Pair | 3/7 | 9/10 |
| Zao · Chuo | Chuo No. 1 Pair | 1/2 | 5/5 |
| Zao · Paradise | Paradise Pair | 3/5 | 2/3 |
| Zao · Juhyo Summit | Zao Ropeway Summit Line | 1/1 | 1/1 |
| Zao · Utopia | Utopia No. 1 Pair | 2/5 | 3/3 |
| Zao · Yokokura & Omori | Yokokura No. 2 Pair | 1/3 | 3/4 |

- Niseko's unresolved lifts are Ace Pair No. 1, Shin Mori-no Gondola and Wonderland Chair A. The operator lists Wonderland A and B together and gives each line its own length and ride time. The directory shows them separately so the mapped B line appears without implying coverage of A. Kokutai and Ni-Kabe share one operator entry and the directory shows all three connected sections. [Niseko United operator maps](https://www.niseko.ne.jp/en/map/) · [Niseko Village lift inventory](https://www.niseko.ne.jp/en/map/village/)
- Furano's operator uses route codes. Nine entries could be matched using positions relative to lifts, junctions and the published lengths. These include K1, listed as Ladies Downhill on the source geometry, and F1, listed as Rinkan. Other codes and both snow escalators remain searchable as operator entries. The Premium Zone stays listed separately. [Prince Hotels trail inventory](https://www.princehotels.com/en/ski/furano/index.html#mountainmap) · [Prince Hotels trail map](https://www.princehotels.com/en/ski/furano/mountain_map.jpg)
- Zao's Chuo Slope listing now groups the two traced downhill lines around Chuo No. 1 Pair. Diamond Valley still lacks a verified name match. The atlas retains Japanese spelling and includes English lift labels. Juhyo Summit opens the upper section of the Zangezaka/Juhyo course and its surrounding terrain. [Zao Mountain Resort area inventory](https://zaomountainresort.com/area-information/) · [Zao Mountain Resort map](https://zaomountainresort.com/gerende/)

## Lift transfers and ride times

In a free-running sector, automated riders switch pistes at directed intersections of mapped trail cores. A switch needs a downstream continuation and cannot arise from parallel approaches passing nearby. Unload and queue connections use a bounded approach of up to 50 m horizontally and 20 m vertically. Authored sectors can also retain their modeled primary return apron. A crossing in the projected map is a routing candidate and can still require local verification where routes overlap at different levels or use operator-controlled access.

In **Trail map → Whole resort**, choose a lift transfer, then press **Play** to watch riders board the first lift, ski the traced descent, and take the arrival lift. Each selected transfer has two mapped terminals and an ordered set of downhill sections. Successive sections must share a mapped point. Where the run stops short of a terminal, the simulator allows a bounded station approach of up to 50 m horizontally and 20 m vertically for operator-supported access. It shows the remaining Zao gaps in the atlas with a link to the itinerary.

| Zao's official Chuo–Juhyo route | Coverage |
| --- | --- |
| Chuo Ropeway to Torikabuto | Mapped lift. The local transfer from its summit to Chuo No. 1 Pair is playable. |
| Chuo Slope to the Paradise Pair base | The Chuo descent is mapped. The nearest rated line to the Paradise Pair base stops 52.8 m from the lift. The winter traverse remains unverified. |
| Paradise Pair A/B | Mapped lift. |
| Zangezaka and Utopia to the summit ropeway | The mapped descent connects to Utopia No. 1 Pair. The nearest rated line to the summit ropeway base is 68.3 m away. The winter station approach remains unverified. |
| Summit Ropeway to Jizo | Mapped lift. The preceding gap prevents simulating the complete itinerary. |

[Zao's official Chuo–Juhyo itinerary](https://zaomountainresort.com/juhyo-route/) · [Operator map](https://zaomountainresort.com/gerende/)

### Zao connector evidence, November 24, 2026

The operator describes the intended direction of travel for both links. The municipal guide also identifies Utopia as a transfer area for Juhyo Kogen station. Its published Chuo-to-Paradise example uses Chuo No. 2 Pair and Katakai as a separate itinerary. The verified transfer list follows the geometry available for the operator's three-lift route. [Operator itinerary](https://zaomountainresort.com/juhyo-route/) · [Municipal Paradise and Utopia guides](https://www.kankou.yamagata.yamagata.jp/zao/winter/gelande/gelande_03.html) · [Municipal Utopia area](https://www.kankou.yamagata.yamagata.jp/zao/winter/gelande/gelande_13.html)

Run `pnpm audit:connectors` to measure both terminal gaps using the same November 23 OpenSkiData geometry and 32 m Terrarium grid as the atlas. The script projects the lift endpoint onto the closest rated line segment and samples the elevation of both points. It reports the nearest line independently for each terminal. That measurement is a lower bound on horizontal access distance and does not establish a rideable traverse.

| Direction of travel | Closest rated line at arrival | Horizontal gap | Terminal elevation minus line elevation | Evidence still needed |
| --- | --- | ---: | ---: | --- |
| Chuo Ropeway upper station → Paradise Pair base | Taihei Course, OSM way 488304979 | 52.8 m | +3.0 m | Georeferenced winter traverse from Chuo Slope to the Paradise Pair queue. Taihei runs away from the chair toward the lower mountain. |
| Paradise Pair upper station → Utopia → Juhyo Kogen station | Lower Utopia trace, OSM way 488305005 | 68.3 m | −5.1 m | Georeferenced winter approach from the Utopia piste to the summit ropeway boarding area. |

The November 24 OpenStreetMap extract of both arrival corridors corroborates the two distances within 0.4 m. It contains nearby service roads and paths at Paradise without ski-route tags and a station footprint at Juhyo Kogen without a downhill approach line to the terminal. The municipal and operator diagrams establish the intended destinations. Neither gap met the current 50 m horizontal approach limit, so the atlas keeps the full itinerary unavailable and shows the evidence needed for each link. [OSM corridor extract](https://api.openstreetmap.org/api/0.6/map?bbox=140.4088,38.1486,140.4244,38.1691) · [OSM attribution](https://www.openstreetmap.org/copyright)

The earlier atlas opened local scenes around individual lifts or lines. Neither Zao arrival lift appeared in its corresponding departure scene. Furano's old gondola scene showed the Link Lift but offered no verified connection to it. The new Furano transfer follows K1 and the upper part of F1 down to the mapped Link Lift access. [Prince Hotels trail map](https://www.princehotels.com/en/ski/furano/mountain_map.jpg)

Run `pnpm validate:transfers` to reproduce the audit. It exercises 1, 8, and 80 riders per route under the bluebird preset. A stall means at least 30 continuous seconds of downhill speed below 0.5 m/s. Completion is measured at the arrival lift's upper terminal. The times are simulation measurements for the scenario, including both lifts and any queue time.

| Transfer | Completed / attempted | Riders who stalled | Last arrival with 80 riders |
| --- | ---: | ---: | ---: |
| Chuo Ropeway → Chuo No. 1 Pair | 89/89 | 0 | 4:01 |
| Paradise Pair → Utopia No. 1 Pair | 89/89 | 0 | 9:35 |
| Kitanomine Gondola → Link Lift | 89/89 | 0 | 6:00 |

| Official inventory, unique names | Runs before → after | Lifts before → after |
| --- | ---: | ---: |
| Niseko United | 64/72 → 64/72 | 25/28 → 26/29 |
| Furano | 7/28 → 9/28 | 9/11 → 9/11 |
| Zao Onsen | 10/23 → 11/23 | 23/26 → 23/26 |

The same audit checks 25 exact Niseko lift matches at nominal speed. Before applying the operator durations, the mean absolute error was 265.7 seconds. After applying them, every measured boarding-to-unload duration matched its published minute value at the audit's 30 Hz sampling resolution. This calibrates the scheduled ride estimate. Queue time, actual operating speed, and capacity require separate observations. Ace Gondola retains its estimate because the operator's timing table leaves the duration blank. [Grand Hirafu](https://www.niseko.ne.jp/en/map/grand-hirafu/) · [Hanazono](https://www.niseko.ne.jp/en/map/hanazono/) · [Niseko Village](https://www.niseko.ne.jp/en/map/village/) · [Annupuri](https://www.niseko.ne.jp/en/map/annupuri/)

## Refreshing the maps

All playable resorts use the [standard resort importer](resort-onboarding.md). Replay the full catalog from the dated snapshot using the checked-in manifests.

```sh
pnpm resort:import config/resorts/*.json --snapshot tests/fixtures/resort-import/full-catalog
pnpm exec vitest run tests/resortNetwork.test.ts tests/resortImport.test.mjs
```

The importer resolves resort boundaries through upstream OpenStreetMap objects, keeps holes in piste polygons, and excludes Nordic-only terrain and retired infrastructure. Zao and Furano bake their default scenes from the same atlas data used at runtime. Their area anchors and verified aliases are in `scripts/japan-network-coverage.json`. Shared areas use upstream source objects where unique. A split, removal, or ambiguous source feature can invalidate an old area link, in which case the app opens that resort’s default area.
