# Resort map coverage

The November 30 release candidate includes a [map alignment review](resort-map-alignment.md) and [results for every catalog entry](resort-map-alignment.csv).

## Comparing the 3D mountain with the trail map

Open **Trail map → View whole resort in 3D**, or select **Camera → Whole resort**. The first view looks uphill along the longest mapped lift. Choose **Face north** to compare it with the north-up atlas. Solid lines trace runs, dashed lines trace lifts, and the outline marks the active simulation window where it can be registered. Click a line to identify it and open its lift area. The searchable trail map offers the same selection by keyboard. **Camera → Lift area** returns to the riders and predicted snow.

The whole mountain uses the atlas's east/south coordinates and the elevations from its paired grid, with the same scale horizontally and vertically. Run widths drawn from centerlines are symbols. Mapped piste polygons retain their outlines. The detailed simulation uses a smaller rotated elevation grid and the vertices of its selected descent. It draws mapped corridors at the 3D mesh resolution so the space between switchbacks stays visible when the elevation samples are farther apart than the trail is wide. Only lifts present in the sector geometry can carry riders. To place that scene in the larger landscape, the simulator checks the primary lift's two terminals, scale and bearing. The November 23 snapshot has 264 atlas/grid pairs locally, of which 32 are in the public build. All 264 default scenes now align with their mapped lifts at both stations.

### Niseko Grand Hirafu opening ride · November 30, 2026

Niseko opens at the Ace Gondola. From the upper station, the advanced **Super to Sennoki** lap follows a short section of Beginners access, the two mapped sections of Super, and Sennoki back to boarding. The 43 points cover 1.85 km horizontally and 1.94 km along the elevated centerline. Each of the three junctions and both station endpoints shares an exact source coordinate. The winter guide lists the gondola at 1,677 m and five minutes. The mapped cable line measures 1,683 m. [Grand Hirafu winter guide](https://www.grand-hirafu.jp/datas/files/2026/10/07/983fbe900f181d7ff43696aacb99e3d429827cbc.pdf) · [Mapped lift](https://www.openstreetmap.org/way/22650058) · [Beginners access](https://www.openstreetmap.org/way/213573381) · [Upper Super](https://www.openstreetmap.org/way/213556385) · [Lower Super](https://www.openstreetmap.org/way/1262511739) · [Sennoki](https://www.openstreetmap.org/way/1154735919)

| Horizontal measurement | Previous 3D scene | Current 3D scene |
| --- | ---: | ---: |
| Gondola station separation | 2,858 m | 1,606 m |
| Base offset from source coordinates | about 116 m | 0.02 m |
| Upper station offset from source coordinates | about 1,378 m | 0.57 m |

The old bake forced the upper station about 1,426 m from its mapped position and clipped both ends to fit the scene. The new offsets measure agreement with the November 23 map before rounding. The elevation grid places the terminals at 314 m and 812 m. The source line tags them at 313 m and 810 m. These checks establish alignment with the map. Field GPS accuracy and operating status require separate evidence.

The solo replay and all eight riders in the group passed the quarter, half and three-quarter checkpoints and returned to the primary queue. The existing Grand Hirafu Family and Niseko Village shortcuts also passed. In the initial November 30 review, Hanazono and Annupuri remained exploratory because their single-way traces ended 53.4 m and 93.8 m from boarding. Saved reports and drafts retain their original trail IDs. The composite descent has its own ID so an observation about the old Super trail can still be paired with its original forecast.

### Niseko, Zao Onsen, and Higashitateyama return audit · December 5, 2026

Auditing exact-shared-vertex downhill chains in the November 23 OpenSkiData snapshot against official Niseko United and Zao Mountain Resort trail maps upgraded **four** previously exploratory areas to declared returns in `config/reviewed-returns.json` without relaxing the `50 m` horizontal / `20 m` vertical station-access limits or fabricating coordinates. All existing area names, default opening areas (`Grand Hirafu · Ace Gondola` and `Uwanodai`), and report trail IDs are preserved.

| Resort and area | Lift and reviewed descent | Mapped sections (exact shared OSM nodes) | Summit gap (H / V) | Base gap (H / V) | Replays (`1 / 8 / 16` riders) |
| --- | --- | --- | ---: | ---: | --- |
| Niseko · Hanazono | [Hanazono Quad #3](https://www.openstreetmap.org/way/22650107) · **Youtei Sunset → Silver Dream** (1,202 m, intermediate) | [Youtei Sunset](https://www.openstreetmap.org/way/213556386) → [Silver Dream](https://www.openstreetmap.org/way/1446633399) from `[2638, 1458]` (`42.87886°N, 140.67718°E`) | `0.0 m / 0.0 m` | `36.0 m / 1.7 m` | `1/1` (545 s), `8/8` (633 s), `16/16` (639 s) |
| Niseko · Annupuri | [Jumbo Pair #3](https://www.openstreetmap.org/way/457906859) · **Utopia** (575 m, intermediate) | [Utopia upper](https://www.openstreetmap.org/way/457906872) → [Utopia;Shirakaba](https://www.openstreetmap.org/way/457906861) → [Utopia lower](https://www.openstreetmap.org/way/457906869) | `25.1 m / 4.7 m` | `0.0 m / 0.0 m` | `1/1` (368 s), `8/8` (415 s), `16/16` (424 s) |
| Zao · Utopia | [Utopia No. 1 Pair](https://www.openstreetmap.org/way/309920446) · **Utopia Slope** (392 m, easy) | [Upper Utopia piste](https://www.openstreetmap.org/way/888270056) → [Utopia piste](https://www.openstreetmap.org/way/488305005) `[2930, 3103] → [2650, 2985]` | `19.8 m / 0.9 m` | `19.6 m / 1.1 m` | `1/1` (217 s), `8/8` (242 s), `16/16` (247 s) |
| Zao · Yokokura & Omori | [Yokokura No. 2 Pair](https://www.openstreetmap.org/way/309920458) · **Yokokura Slope** (610 m, easy) | [Upper Yokokura piste](https://www.openstreetmap.org/way/488304994) to `[1727, 2392]` → [Lower Yokokura piste](https://www.openstreetmap.org/way/888270062) to `[1675, 2218]` | `8.5 m / 0.2 m` | `27.3 m / 2.6 m` | `1/1` (350 s), `8/8` (387 s), `16/16` (397 s) |

All four replays completed with `0` remote enqueues, `0` skipped approaches, `0` stalled riders, and 100% sequential named-trail checkpoints (`25% / 50% / 75%`). Niseko United now has **5/5** named areas declared; Zao Onsen now has **4/7** named areas declared (`Chuo`, `Utopia`, `Yokokura & Omori`, and `Chuo No. 2 Pair A/B`). [Niseko Hanazono map](https://www.niseko.ne.jp/en/map/hanazono/) · [Niseko Annupuri map](https://www.niseko.ne.jp/en/map/annupuri/) · [Zao Mountain Resort map](https://zaomountainresort.com/gerende/)

Four audited areas genuinely lack a continuous mapped return within the `50 m` horizontal / `20 m` vertical limits and remain exploratory with their partial descents and visible gap disclosures intact:

| Resort and area | Lift terminals (atlas / WGS84 / DEM) | Nearest mapped way and endpoint | Measured gap (H / V) | Evidence still needed |
| --- | --- | --- | ---: | --- |
| Zao · Uwanodai ([Sunrise Pair](https://www.openstreetmap.org/way/309920433)) | Top `[2231, 1199]` (`38.16719°N, 140.40637°E`, 1,090.5 m) · Base `[1773, 1205]` (`38.16714°N, 140.40113°E`, 955.2 m) | Unnamed piste [OSM way 488304975](https://www.openstreetmap.org/way/488304975) (`2a224bb6`) ends `[1802, 1153]` (`38.16761°N, 140.40147°E`, 963.1 m) | Base `59.5 m / 7.9 m` (top `40.4 m / 1.4 m`) | Georeferenced winter base apron / queue connector linking the lower Uwanodai piste to Sunrise Pair boarding. |
| Zao · Paradise ([Paradise Pair A/B](https://www.openstreetmap.org/way/309920443)) | Top `[3919, 2567]` (`38.15489°N, 140.42568°E`, 1,522.9 m) · Base `[3594, 2133]` (`38.15879°N, 140.42196°E`, 1,350.1 m) | [Paradise Bypass](https://www.openstreetmap.org/way/488304990) (`9eaf289e`) ends `[3628, 2092]` (`38.15916°N, 140.42235°E`, 1,347.5 m); [Taihei Course](https://www.openstreetmap.org/way/488304979) passes `52.8 m` away heading downhill | Base `53.3 m / 2.6 m` (`52.8 m / 3.0 m` to Taihei) | Georeferenced lower Paradise finish / winter queue approach to Paradise Pair A/B boarding. |
| Zao · Juhyo Summit ([Zao Ropeway Summit Line](https://www.openstreetmap.org/way/309920444)) | Top `[4400, 2585]` (`38.15473°N, 140.43118°E`, 1,666.6 m) · Base `[2613, 2926]` (`38.15166°N, 140.41074°E`, 1,335.3 m) | [Zangezaka / Juhyo Course](https://www.openstreetmap.org/way/488304992) (`63dbfeb5`) ends `[3966, 2571]` (`38.15485°N, 140.42622°E`, 1,536.1 m); closest lower [Utopia piste](https://www.openstreetmap.org/way/488305005) stops `68.3 m` from Juhyo Kogen station | Base `1,398.8 m / 200.8 m` (`68.3 m / 5.1 m` via Utopia) | Georeferenced winter approach from lower Utopia to Juhyo Kogen boarding (same unresolved gap that gates the full `transfer-chuo-juhyo` itinerary). |
| Shiga Kogen · Higashitateyama Olympic Course (`b933b801` Gondola) | Top `[1984, 44]` (`36.72934°N, 138.52024°E`, 1,967.8 m) · Base `[824, 571]` (`36.72460°N, 138.50722°E`, 1,545.9 m) | `Higashitateyama Olympic Course` (`1ddcca0c`) starts `[2111, 55]` (`36.72924°N, 138.52166°E`, 1,960.6 m; vertex 6 `[1989, 82]` passes `38.3 m / 7.9 m` from gondola top) and ends `[1306, 522]` (`36.72504°N, 138.51263°E`, 1,689.2 m) with zero rated runs within `80 m` of base | Top `127.5 m / 7.2 m` (vertex 6 `38.3 m / 7.9 m`); Base `484.5 m / 142.5 m` | Sourced continuous lower trail from `[1306, 522]` (`1,689.2 m`) down to the Gondola base (`1,545.9 m`) or an operator-corroborated alternate lower destination; the verified 5-section `Forest Course → Bunadaira` transfer remains active. |

### Pyeongchang course scorecards · November 30, 2026

This initial review covers the two opening descents. The subsequent survey adds four rides, one ski-and-lift loop and measurements for 37 operator-listed pistes and parks. [Current Pyeongchang results](resort-map-alignment.md#mona-yongpyong-and-phoenix-pyeongchang)

Select **Panorama** or **Rainbow Paradise** in the whole-resort 3D view to highlight the connected descent. A circle marks its finish. **Ride mapped descent** starts the group at the mapped upper end. The searchable trail map opens the same ride, and a shared area link restores it.

| Selected ride | Named trace | Connected continuation | Distance to ride | Horizontal gap from gondola unload to start / finish to boarding |
| --- | ---: | ---: | ---: | ---: |
| Phoenix · Panorama to Sparrow | 1,307 m | 769 m on Sparrow | 2,076 m | 82 m / 404 m |
| Mona Yongpyong · Rainbow Paradise to Dragon Plaza | 4,414 m | 597 m on the shared base piste | 5,012 m | 38 m / 39 m |

**Phoenix.** The operator’s course table gives Panorama 1,450 m and Sparrow 978 m. Its overview also advertises 2.4 km for Panorama. The operator map gives each section its own name. Their mapped ways share node 3413882599, including the same tagged elevation of 806 m. The ride ends at node 3413882605, where Extreme Park begins. The gondola is a further 404 m away in a straight line. The upper and lower station elevation gaps on the grid are 3 m and 42 m. The public guide supplies no continuous gondola return trace. [Operator course table](https://www.phoenixhnr.co.kr/api/snowpark/slope) · [Operator overview and slope map](https://www.phoenixhnr.co.kr/en/static/pyeongchang/snowpark/slope-lift) · [Panorama geometry](https://www.openstreetmap.org/way/334275339/history/6) · [Sparrow geometry](https://www.openstreetmap.org/way/334275340/history/7)

**Mona Yongpyong.** The operator lists Rainbow Paradise at 5,600 m with a 702 m drop. The November 29 OSM revision adds five vertices above the November 23 trace and a separate downhill way from its lower end. The named line now has 169 vertices. At node 5173609284 the ride joins the unnamed base piste. It follows that way to node 14429590098, beside Dragon Plaza, before the line turns across the base. All 19 continuation vertices are preserved. The mapped finish is 39 m from the gondola pin. The upper and lower station elevation gaps on the grid are about 1 m each. The app leaves boarding access unverified and identifies the shared piste separately from the named trail. [Operator course guide](https://www.yongpyong.co.kr/mobile/eng/skiNboard/slopeInfo.do) · [Operator map](https://yongpyong.co.kr/eng/skiNboard/slopeMap.do) · [Named line](https://www.openstreetmap.org/way/533233476/history/8) · [Base piste](https://www.openstreetmap.org/way/1586249894/history/1)

Lengths follow the 3D centerline using tagged elevations where present and the resort’s 32 m elevation grid elsewhere. Station gaps are horizontal endpoint distances and DEM elevation differences. Both rides completed with one and eight simulated riders crossing nine ordered checkpoints. Their terminals and travel times have no independent skier GPS verification.

The November 23 whole-resort maps contained 21 mapped run segments and seven lifts at Phoenix, and 34 segments and 12 lifts at Yongpyong. The initial detailed scenes modeled seven runs at Falcon and two at Silver. The November 30 supplement adds one mapped base-piste section at Yongpyong. The original map comparison found Phoenix’s gondola within 1 m of the operator’s published 1,683 m. The operator maps also identify the Gold lift serving both Gold Valley sections. [Phoenix gondola](https://www.phoenixhnr.co.kr/en/static/pyeongchang/experience/leisure/gondolra) · [Yongpyong lift assignments](https://www.yongpyong.co.kr/mobile/eng/skiNboard/slopeInfo.do)

In the original November 23 geometry, the detailed ride elevations differed from the source grid by at most 0.94 m over 18 Panorama vertices and 3.49 m over 164 Rainbow Paradise vertices. Across all distinct tagged vertices the grid-to-atlas mean absolute differences were 10.50 m at Phoenix (199 points) and 4.96 m at Yongpyong (768 points). The inputs can share underlying terrain sources.

Before the Niseko correction, the catalog registration check aligned 263 of 264 default lift areas. The separate lap audit found declared return geometry at 245 resorts and classified 19 as untested. Both priority resorts also retained their passing default return laps.

## Original resort inventory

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

The same audit checks 25 exact Niseko lift matches at nominal speed. Before applying the operator durations, the mean absolute error was 265.7 seconds. After applying them, every measured boarding-to-unload duration matched its published minute value at the audit's 30 Hz sampling resolution. This calibrates the scheduled ride estimate. Queue time, actual operating speed, and capacity require separate observations. That operator table omitted Ace Gondola. The subsequent Grand Hirafu winter-guide check supplied its five-minute nominal ride. [Grand Hirafu](https://www.niseko.ne.jp/en/map/grand-hirafu/) · [Hanazono](https://www.niseko.ne.jp/en/map/hanazono/) · [Niseko Village](https://www.niseko.ne.jp/en/map/village/) · [Annupuri](https://www.niseko.ne.jp/en/map/annupuri/)

## Refreshing the maps

All playable resorts use the [standard resort importer](resort-onboarding.md). The full-catalog test replays each checked-in manifest against the snapshot collected for it and compares the generated assets byte for byte.

```sh
pnpm exec vitest run tests/resortNetwork.test.ts tests/resortImport.test.mjs
```

The importer resolves resort boundaries through upstream OpenStreetMap objects, keeps holes in piste polygons, and excludes Nordic-only terrain and retired infrastructure. Zao and Furano bake their default scenes from the same atlas data used at runtime. Their area anchors and verified aliases are in `scripts/japan-network-coverage.json`. Shared areas use upstream source objects where unique. A split, removal, or ambiguous source feature can invalidate an old area link, in which case the app opens that resort’s default area.

## Colorado pilot

Breckenridge and Winter Park are locally playable under their original directory IDs. The selector and day planner identify the selected lift area. The atlas includes mapped terrain across each mountain and searchable operator listings where geometry is missing. The figures below use the November 25 Colorado-local capture. A match means the signed name or a known alias has geometry. A matched feature can be a partial trail or a polygon.

| Resort and planning area | Official trail names matched | Official lift names matched | Rated trail lines / lift lines | Riders completing the lap |
| --- | ---: | ---: | ---: | ---: |
| Breckenridge, Peak 8 · Park Lane | 114 / 226 | 30 / 35 | 158 / 35 | 1 solo and 8 of 8 together |
| Winter Park, Mary Jane · Bluebell | 128 / 172 | 20 / 26 | 147 / 25 | 1 solo and 8 of 8 together |

**Breckenridge.** Riders took the FIVE SuperChair, skied Park Lane, and returned to that chair's queue. The simulator takes 4:10 from boarding to unloading, using the duration estimated by the rider in a March 2024 winter recording. This is a single observed ride. The surveyed approaches are 19 m at the top and 27 m at the base. Peak 8 has matches for 30 of its 39 operator trail names. Peak 7 Alpine has zero of ten. The separate Independence SuperChair trial on Pioneer failed the rider return check. The official inventory includes upper and lower sections and named terrain features, which affects the denominator. [Filmed winter ride](https://www.youtube.com/watch?v=hxMOYajRJwY) · [Official trail map](https://www.breckenridge.com/the-mountain/about-the-mountain/trail-map.aspx) · [Operator inventory](https://www.breckenridge.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx)

**Winter Park.** Riders took Sunnyside Express and returned to its queue on mapped Mary Jane terrain. Seven of the nine took Bluebell on the observed lap and two took Edelweiss. The surveyed Bluebell approaches are 45 m at the top and 14 m at the base. The simulator uses the published 3.8-minute chair ride. Mary Jane has matches for 44 of its 58 operator trail names and all six lifts. The Cirque has two of 12 trail names and zero of one lift. The Prospector Express trial on Jack Kendrick failed the group return check. [Operator map](https://www.winterparkresort.com/the-mountain/mountain-information/maps) · [Published lift ride times](https://www.winterparkresort.com/the-mountain/mountain-information/statistics) · [Operator inventory](https://www.mtnpowder.com/feed?resortId=5)

The reproducible lap audit prints the full inventory by area, station approach distances, rider counts and elapsed simulation time. The archived open-data extracts retain original feature and membership IDs. [OpenSkiData](https://www.openskidata.org/) · [Import and audit commands](resort-onboarding.md#coverage-and-replay)

### Forecast and observation coverage

Both areas use the shared snow engine. Each had 56 first-issued forecast pairs for November 26, covering seven named trails at eight hours from 08:00 through 15:00 Mountain time. The pilot verified each saved forecast preceded its target hour. Earlier exploratory areas retain their original forecasts. A second capture added zero rows. There were zero matching firsthand observations. The local service also served a current forecast edition at each resort's stable URL.

Copper Mountain SNOTEL, 3,200 m and 10.7 km from the modeled Breckenridge base, supplied 66 snow-depth and 67 temperature readings in the sampled window. Berthoud Summit, 3,444 m and 9.2 km from the modeled Winter Park base, supplied 67 of each. Both stations qualify for independent depth and temperature scoring. Both report on a fixed UTC−8 station clock. The resort clock is America/Denver. The sample ended November 25 at 19:00 Mountain time. Operator sampling for the pilot took place after ski hours, so same-day lift and trail availability remains unverified. [Copper Mountain station](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=415&state=co) · [Berthoud Summit station](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=335&state=co)

### Cost and next candidates

| Raw bytes measured locally | Breckenridge | Winter Park |
| --- | ---: | ---: |
| Atlas, terrain and lazy-loaded sector JS | 237,938 | 200,839 |
| One weather edition | 29,690 | 30,234 |
| One paired forecast file for the accepted area | 11,597 | 11,579 |

One measured evening refresh used a single Open-Meteo request for four locations and one NRCS request per resort. The operator polling window was closed. A ski-hours refresh can add up to two operator requests. The latest-forecast alias holds an additional copy of the current edition. Actual retained storage depends on forecast revisions and retention. The public live beta continues to cover Heavenly.

Brighton and Solitude completed the next local pilot in Utah. [Utah coverage and lap checks](#utah-pilot)

## Keystone

Keystone opens locally on Dercum Mountain at Ranger and Scout. Under **Trail map → Whole resort**, choose one of three tested laps. In each trial a solo rider and eight riders in a group boarded, unloaded, skied the named run, and returned to the same chair. Times below cover boarding to unloading at nominal speed and come from the map data. We have no independent ride or queue timings for these chairs. [Official winter trail map](https://www.keystoneresort.com/the-mountain/about-the-mountain/trail-map.aspx) · [OpenSkiData](https://www.openskidata.org/)

| Area and run | Chair | Chair estimate | Mapped gap at unload / base | Riders returned |
| --- | --- | ---: | ---: | ---: |
| Dercum Mountain · Scout | Ranger | 2:36 | 49.9 m / 0 m | 9 / 9 |
| A51 · Main Street | A-51 | 8:24 | 23.4 m / 33.1 m | 9 / 9 |
| Mountain House · Learning Area | Discovery | 2:00 | 0 m / 0 m | 9 / 9 |

The Discovery chair and run share endpoint coordinates. Riders previously steered back into the upper platform after unloading. They now join the first clear stretch of trail and skate around the booth when needed. The Cat Dancer trial on Santiago Express stopped short of qualifying. Its mapped downhill endpoint lies 68.7 m from the base station, beyond the 50 m limit, and the solo rider failed to return during the 25-minute test.

The November 25 Mountain-time capture contains 182 rated trail lines and 20 lift lines. It matches 119 of 144 operator trail names and 17 of 21 lift names. Dercum accounts for 21 of the 25 unmatched trails. Double Barrel 1, Double Barrel 2, Sun Kid, and Triangle remain searchable under their operator names with unverified geometry. Thirteen lift lines supply a mapped ride duration. The evening operator response supplied an inventory. A later request returned an error page, and fresh ski-hours status still needs an observation. [Keystone lift and terrain status](https://www.keystoneresort.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx)

The shared engine archived 80 first-issued forecasts for November 26, covering ten trails in the default area from 08:00 to 15:00 Mountain time. Repeating the capture added zero rows. No firsthand surface reports matched. Grizzly Peak SNOTEL is 8.8 km from the modeled base at 3,386 m elevation. The sample supplied 70 hourly depth and 70 temperature readings that passed quality checks. [Grizzly Peak station](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=505)

The atlas, terrain and deferred sector together occupy 251,180 bytes. One local forecast edition used 37,781 bytes, and the first paired validation file used 14,566 bytes. A measured refresh used one Open-Meteo request for six weather points across the three Colorado resorts, plus one NRCS request for Keystone.

## Utah pilot

Both Ikon destinations are playable locally under their original directory IDs. Brighton opens on Sunshine at Snake Creek Express. Solitude opens on the intermediate trail named *TBD* in both the operator’s inventory and the map. Its atlas also offers beginner Easy Street and advanced Roller Coaster. Each area uses the shared rider and snow engines. [Brighton winter maps](https://www.brightonresort.com/trail-maps) · [Solitude winter maps](https://www.solitudemountain.com/mountain-and-village/mountain-information/maps)

| Resort | Operator trail names matched | Operator lift names matched | Rated trail lines / lift lines | Default area forecasts per ski day |
| --- | ---: | ---: | ---: | ---: |
| Brighton | 50 / 76 | 6 / 8 | 90 / 8 | 10 trails × 8 hours |
| Solitude | 47 / 90 | 8 / 10 | 61 / 9 | 6 trails × 8 hours |

The terrain grids have 32 m spacing. Brighton’s source inventory identifies Snake Creek in the Snake Creek Express area. The six-seat Crest Express line matches Crest 6. The two unnamed mapped lifts lack evidence tying either to Caterpillar or Porcupine. Solitude’s Powderhorn 2 matches Powderhorn II. Magic Carpet and Soli Parks Tow remain searchable without a verified map match. The Solitude inventory excludes Nordic and snowshoe routes, including five snowshoe routes tagged as non-Nordic by the feed. [Brighton operator board](https://www.brightonresort.com/conditions) · [Mapped Crest lift](https://www.openstreetmap.org/way/137706713) · [Solitude operator feed](https://www.mtnpowder.com/feed?resortId=65)

| Resort and lap | Measured horizontal gap, summit / base | Nominal chair time | Riders completing named return |
| --- | ---: | ---: | ---: |
| Brighton, Snake Creek Express · Sunshine | 23 m / 9 m | [5:20](https://www.youtube.com/watch?v=6dw4pCt4Jx8) | 9 / 9 |
| Solitude, Apex Express · TBD | 42 m / 13 m | [3:20](https://www.youtube.com/watch?v=skU84jb82ew) | 9 / 9 |
| Solitude, Link · Easy Street | 10 m / 10 m | [3:50](https://www.youtube.com/watch?v=bMWyirREBYI) | 9 / 9 |
| Solitude, Sunrise · Roller Coaster | 14 m / 15 m | [7:55](https://www.youtube.com/watch?v=i8kWPmxO1T8) | 9 / 9 |

The four chair times are the filmmaker’s estimates from November 2022 recordings. Wind, stops and loading can change the actual ride. Each lap test started one rider, then eight together, in the departure queue and checked that all skied the named trail and returned to the same lift. The first Brighton group managed only three returns. The other five riders were trying to reach a run on the far side of the upper terminal. Mapped riders now follow the existing path around the platform when it blocks the route to the trail entrance. The six- and ten-trail figures refer to the default planning areas. Whole-resort atlas coverage is larger.

### Weather and validation

Brighton SNOTEL at 2,679 m is 0.1 km from the modeled Brighton base and 3.5 km from Solitude’s Eagle base. It supplied 73 valid hourly measurements each for snow depth and temperature for this audit. Both forecasts reference this single site. It provides direct evidence at one elevation and location. The local service served the November 26 weather editions before opening. For November 27 the daily validation archive contains 80 Brighton and 48 Solitude trail-hours issued before their target hours. Retrying the capture preserved all 128. No firsthand trail reports matched those forecasts at the time of the audit. [USDA Brighton station](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=366&state=ut)

Both current status checks were unverified at approximately 03:17 Mountain time on November 26. Replaying Brighton’s previous trail update at its November 25 12:38 Mountain timestamp matched 50 mapped trail names. Solitude’s feed refreshed overnight, but the newest individual trail timestamp was November 24. The existing daytime audit includes both feeds. [Brighton conditions](https://www.brightonresort.com/conditions) · [Solitude conditions](https://www.solitudemountain.com/mountain-and-village/conditions-and-maps)

The uncompressed atlas, terrain and deferred sector assets total 153,608 bytes for Brighton and 119,901 for Solitude. One local forecast edition used 40,428 and 27,836 bytes respectively. The paired validation files used 14,709 and 10,779 bytes. One regional Open-Meteo request supplied both resorts’ base and summit weather. This local refresh also made two requests to the same NRCS station.

## Vail and Arapahoe Basin

Both Colorado resorts use the shared simulator. The November 23 OpenSkiData extract identifies each resort’s lift and trail geometry. The November 27 import matched operator inventories, sampled terrain on a 32 m grid and checked current weather at mapped lower and upper lift stations. Vail uses Vail Mountain SNOTEL and Arapahoe Basin uses Grizzly Peak SNOTEL. [Vail trail map](https://www.vail.com/the-mountain/about-the-mountain/trail-map.aspx) · [Arapahoe Basin trail maps](https://www.arapahoebasin.com/trail-maps/) · [Vail Mountain station](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=842) · [Grizzly Peak station](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=505)

| November 27 local import and lap audit | Vail | Arapahoe Basin |
| --- | ---: | ---: |
| Verified return lap | Earl’s Express Lift → Champagne Glade | Zuma Lift → Cooper |
| Mapped gaps at unload / return | 17 m / 23 m | 10 m / 13 m |
| Simulated riders returning via the named trail | 1 solo and 8 of 8 in a group | 1 solo and 8 of 8 in a group |
| Rated trail lines / lift lines | 323 / 32 | 102 / 9 |
| Operator trail names matched | 162 of 277 | 98 of 155 |
| Operator lift names matched | 27 of 34 | 9 of 9 |
| Atlas, terrain and deferred sector bytes | 452,998 | 125,464 |
| Sample forecast edition, JSON / Brotli bytes | 26,881 / 4,897 | 38,138 / 7,157 |

Earl’s chair takes 5 minutes at the nominal mapped speed. Zuma uses a published 9-minute ride, consistent with the 4,164 ft lift and 450 ft/min design speed in the resort’s 2025 master plan. Actual rides vary with stops and holds. The separate High Noon test at Arapahoe Basin failed to return riders to Black Mountain Express within 25 simulated minutes. Only Cooper qualified as a featured lap there. [Zuma opening report](https://www.saminfo.com/5088-737-arapaho-basin-unwraps-new-terrain/) · [Resort master plan, Table 1](https://www.fs.usda.gov/media/255839)

An isolated preopening replay saved 48 first-issued trail-hours at Vail and 80 at Arapahoe Basin for November 27. A repeat saved zero duplicate rows. The operator matches measure map coverage. Live availability depends on the timestamp of each operator update, and snow-surface accuracy still needs matched firsthand observations. [Vail operator board](https://www.vail.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx) · [Arapahoe Basin operator board](https://www.arapahoebasin.com/snow-report/)

## Beaver Creek, Copper Mountain and Steamboat

The November 28 import added eleven featured laps. Each lap passed the same simulation check with one rider and with eight riders together. All 99 riders boarded the chair, descended the named run and returned to the same queue. Select a resort under **Colorado**, then open **Trail map → Whole resort** to switch to another featured lap.

| Resort | Featured laps (default first) | Rated trail lines / lift lines | Operator trail names matched | Operator lift names matched |
| --- | --- | ---: | ---: | ---: |
| Beaver Creek | Red Buffalo, Journey, Cabin Fever | 246 / 25 | 109 of 167 | 16 of 25 |
| Copper Mountain | Ptarmigan, Windsong, Revenge, Bariloche | 153 / 23 | 122 of 165 | 21 of 23 |
| Steamboat | Pony Express Liftline, Spike, Morningside Liftline, Edge of the World | 189 / 24 | 177 of 196 | 19 of 24 |

The atlas includes other mapped lines. At Copper, riders on Union Park and Far East did not return to Rendezvous and Alpine respectively in the lap test, so those descents appear on the map without a featured return lap. The entries above use the November 23 OpenSkiData export, 32 m terrain grids and the operators’ winter inventories. [Beaver Creek trail map](https://www.beavercreek.com/the-mountain/about-the-mountain/trail-map.aspx) · [Copper Mountain trail map](https://www.coppercolorado.com/the-mountain/trail-area-maps/winter-trail-map/) · [Steamboat trail map](https://www.steamboat.com/the-mountain/trail-map)

The atlas, terrain and deferred default-sector files total 325,459 bytes for Beaver Creek, 199,272 for Copper and 249,528 for Steamboat. Each new resort uses the shared snow engine with base and summit forecasts. The November 28 local editions included hourly predictions for 10, 6 and 10 default-sector trails respectively, plus a reading from McCoy Park, Copper Mountain or Dry Lake SNOTEL. At the morning check only Steamboat supplied a current operator status update. The other two displayed unknown availability and linked to the official status page. Firsthand observations are still needed to measure trail-surface accuracy.

## Washington Cascades

Stevens Pass and Crystal Mountain share the **Washington** picker region. Select a resort to open its day plan, then use **Trail map → Whole resort** to ride another area. Each featured lap below returned one solo rider and all eight riders in a group to the starting chair via the named descent.

| Resort | Featured laps (default first) | Rated trail lines / lift lines | Operator trail or park labels matched | Lift labels matched |
| --- | --- | ---: | ---: | ---: |
| Stevens Pass | Kehr’s Chair → Showcase, Daisy → Easy Street, Skyline Express → Skyline | 74 / 14 | 39 of 57 | 10 of 10 |
| Crystal Mountain | Green Valley → Green Valley, Forest Queen Express → Queens, Gold Hills → Gold Hills | 85 / 11 | 54 of 86 | 10 of 11 |

Stevens’ named inventory comes from the front side and Mill Valley panels of the winter map linked by the resort. The published board contained no named status rows at the morning check. Crystal’s inventory comes from its winter operating feed, which supplied timestamped status for part of the resort. Both use the November 23 OpenSkiData geometry and 32 m terrain. [Stevens winter map](https://www.stevenspass.com/the-mountain/about-the-mountain/trail-maps.aspx) · [Crystal winter map](https://www.crystalmountainresort.com/the-mountain/trail-maps) · [Crystal operating report](https://www.crystalmountainresort.com/the-mountain/mountain-report-and-webcams)

The three Stevens chairs use mapped ride estimates of 4:54, 4:12 and 5:24. Crystal’s lift inventory lists 2.9 minutes for Green Valley and 4.6 for Forest Queen. Gold Hills has no listed duration. Its nominal 4.3 minutes assumes 86 evenly spaced three-seat chairs at 1,800 passengers per hour and half the circuit uphill. These estimates exclude lift stops and queues. The map shows the source beside the duration. [Crystal lift inventory](https://liftblog.com/crystal-mountain-wa/) · [Operator lift specifications](https://www.crystalmountainresort.com/media/mountain-stats-and-facts)

Stevens’ lower weather point is the Southern Cross base in Mill Valley. This brackets the lower-elevation Stevens Pass station with real lift-served terrain. Crystal uses Morse Lake SNOTEL. The first local editions archived 56 and 72 trail-hours, respectively, before modeled opening on November 28. Trail-surface accuracy still needs firsthand reports. The deployable atlas, terrain and deferred sector assets total 99,530 and 141,292 bytes, respectively. [Stevens Pass station](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=791&state=WA) · [Morse Lake station](https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=642&state=WA)

## North American regional expansion

The November 28 local release added 20 Epic and Ikon resorts. In each named lap, a solo rider and a group of eight boarded, unloaded, skied the specified trail and returned to the same chair. Chair travel matched the sourced nominal duration within one second. The two endpoints of each featured descent also met the 50 m horizontal and 20 m vertical station limits.

| Resort | Default lap | Verified laps | Rated trail lines / lift lines | Operator trail or park labels mapped | Operator lift labels mapped |
| --- | --- | ---: | ---: | ---: | ---: |
| Afton Alps | 9 · Susie's Meadow | 7 | 56 / 20 | 28 / 34 | 15 / 20 |
| Alpental | Armstrong Express · Debbie's Gold | 2 | 32 / 6 | 13 / 19 | 4 / 6 |
| Bear Mountain | Access Xpress · Easy Street | 4 | 26 / 11 | 22 / 28 | 5 / 7 |
| Big Sky Resort | Powder Seeker 6 · Morningstar | 1 | 433 / 45 | 239 / 318 | 19 / 40 |
| Blue Mountain | Orchard Express · Southern Cross | 6 | 55 / 13 | 41 / 60 | 11 / 11 |
| Boyne Mountain | Meadows · The Meadows | 4 | 58 / 10 | 48 / 65 | 10 / 10 |
| Fernie Alpine Resort | White Pass Quad · Quite Right | 2 | 118 / 10 | 53 / 83 | 6 / 10 |
| Kicking Horse | Stairway to Heaven · Cloud Nine | 2 | 57 / 5 | 28 / 127 | 4 / 5 |
| Loon Mountain | Lincoln Express Quad · Cruiser | 2 | 80 / 12 | 64 / 73 | 9 / 13 |
| Mount Snow | Outpost #10 · Olympic | 3 | 120 / 19 | 82 / 85 | 17 / 17 |
| Okemo | South Ridge Quad B · Open Slope | 7 | 126 / 21 | 124 / 130 | 18 / 21 |
| Park City | Eagle Lift · C.B.'s Run | 4 | 361 / 43 | 284 / 349 | 29 / 44 |
| Snow Summit | Chair 9 · Skyline Creek | 1 | 36 / 15 | 21 / 33 | 9 / 11 |
| Snowshoe Mountain | Cascade · Cascade | 4 | 61 / 13 | 53 / 63 | 11 / 14 |
| Stratton | Sunrise Express · Sunriser Supertrail | 3 | 147 / 17 | 101 / 117 | 12 / 14 |
| Sugarbush Resort | Sunshine Quad · Riemergasse | 2 | 142 / 18 | 128 / 139 | 14 / 16 |
| Sugarloaf | Double Runner East · Boardwalk | 2 | 136 / 15 | 95 / 176 | 11 / 15 |
| Sunday River | Little White Cap Quad · Starburst | 5 | 143 / 20 | 115 / 140 | 18 / 19 |
| The Highlands | Interconnect · Lois Lane | 3 | 47 / 7 | 41 / 55 | 6 / 8 |
| The Summit at Snoqualmie | Pacific Crest · Big Bill | 8 | 103 / 20 | 44 / 64 | 19 / 19 |

**Forecast coverage.** All 20 use the shared weather and snow engine. At the November 28 check, the local service served nine hourly forecasts at each resort, covering 150 default-sector trails. Park City, Big Sky, The Summit at Snoqualmie and Alpental also supplied station readings. At the 16:35 UTC check, Big Sky and Bear Mountain supplied current operator status. The other 18 showed unverified availability. Skiers can open each operator’s report from the app. The new resorts entered the daily validation job after their November 28 opening cutoff. Trail-surface accuracy requires matched firsthand reports.

**Shared and partial sources.** Summit West, Central and East share a status feed with Alpental. Each destination reads only its mountain areas. At Snowshoe, the main mountain and Silver Creek are both included. Fernie and Kicking Horse publish lift and grooming updates on different clocks. Their winter inventories supplied names, but their April lift timestamps could not establish November openings. Their daytime lift status becomes eligible when the dedicated board is current. [The Summit and Alpental maps](https://www.summitatsnoqualmie.com/trail-maps) · [Snowshoe Mountain report](https://www.snowshoemtn.com/mountain-info/mountain-report) · [Fernie snow report](https://skifernie.com/conditions/snow-report/) · [Kicking Horse snow report](https://kickinghorseresort.com/conditions/snow-report/)

**Local time in the Canadian Rockies.** Fernie and Golden kept UTC−6 when most Mountain Time locations switched back in November 2026. The app applies the local rule even on older phones and Macs, and the importer checks the provider's numerical UTC offset at both elevations. After this correction, each resort archived 40 forecasts for trail-hours still ahead that day. [East Kootenay time decision](https://engage.rdek.bc.ca/timechange) · [Golden council decision](https://www.golden.ca/town-hall/news-notices/council-reconsiders-supports-permanent-mountain-daylight-time-utc-6-golden)

**Storage.** The 20 new map, elevation and lazy-loaded sector assets total 3,306,938 bytes. Both compact source replay packages together occupy 2,483,744 bytes before filesystem overhead. The global map export remains in the existing private archive.

At the end of this batch Stowe, Crested Butte, Tremblant, Wildcat and Nakiska still needed verified starting areas. Inverness at Sugarbush and Golden Eagle Express at Kicking Horse also needed further rider checks. The following batch revisited all seven.

## Connected laps in the Northeast, Rockies and California

The November 28 local expansion brought the directory to 55 playable resorts and 183 forecast-only destinations. Each featured lap has a sourced chair duration and a continuous descent back to that lift. A solo rider and a group of eight crossed three checkpoints inside the trail corridor in order and returned to their chair. Operators can list trails, parks and lifts that have no matching line in the map snapshot. The last two columns show that coverage explicitly.

| Resort | First playable lap | Verified laps | Default trails | Operator trail labels mapped | Operator lift labels mapped |
| --- | --- | ---: | ---: | ---: | ---: |
| Aspen Highlands | Cloud Nine · Gunbarrel to Red Onion | 2 | 10 | 49 / 124 | 5 / 5 |
| Aspen Mountain | Ruthie's · Ruthie's Run to Summer Road | 2 | 10 | 87 / 138 | 6 / 6 |
| Buttermilk | West Buttermilk Express · Big Face Hollow | 3 | 10 | 35 / 48 | 4 / 5 |
| Crested Butte | Red Lady Express Lift · Peanut to Lower Twister | 8 | 10 | 81 / 168 | 15 / 15 |
| Nakiska | Gold Chair · Little Hunter to Amphitheater | 2 | 10 | 49 / 71 | 4 / 4 |
| Schweitzer | Lakeview Triple · The Face | 3 | 7 | 64 / 115 | 10 / 10 |
| Snow Valley | Chair 1 · Upper Wine Rock to Thunder Mountain | 6 | 10 | 28 / 32 | 9 / 10 |
| Snowmass | Coney Express · Coney Glade to Fanny Hill | 6 | 10 | 83 / 130 | 16 / 20 |
| Stowe | Sensation Quad · Upper Sterling to Lower Sterling | 5 | 10 | 112 / 130 | 11 / 12 |
| Tremblant | Lowell Thomas Express · Rope Tow to Rigodon | 1 | 10 | 86 / 129 | 10 / 15 |
| Wildcat | Bobcat Triple · Lower Catapult | 2 | 9 | 41 / 48 | 4 / 5 |

At Snow Valley, for example, Chair 1 returns via Upper Wine Rock, The Chute, Big Bowl, Mambo Alley and Thunder Mountain. The quality overlay follows only the sections ridden. Shared junctions must exist at the same source coordinate before the map is rounded. At either end the trail must meet the surveyed station within 50 m horizontally and 20 m vertically. [Snow Valley winter maps](https://www.bigbearmountainresort.com/mountain-information/trail-maps)

**Operator evidence.** The Aspen Snowmass winter boards publish trail names and nominal lift travel times for each mountain. In the reviewed responses, all four lift boards omitted update times. The app displays unknown availability when the operator supplies no recent timestamp. Snow Valley and Schweitzer share a provider and use their own named resort rows. At Nakiska the operator map identifies Sundance as trail 25 and marks the Bronze area as temporarily closed. The two featured laps start at Gold and Silver. [Aspen Snowmass lift status](https://www.aspensnowmass.com/four-mountains/buttermilk/lift-status) · [Schweitzer’s report](https://www.schweitzer.com/mountain-info/mountain-report) · [Nakiska winter map](https://skinakiska.com/wp-content/uploads/2025/12/NAKISKA-TRAIL-MAP25.pdf)

**Other existing resorts.** Sugarbush now offers the Inverness Quad lap. Kicking Horse offers Golden Eagle Express back via It’s a Ten. Its mapped 7.22 km descent and 10 min 12 s chair ride exceed the standard short-lap replay. The solo rider returned in 43 min 19 s and the group of eight in 49 min 18 s, including the lift. These times are simulation measurements. Both resorts retained their existing starting areas. [Sugarbush mountain report](https://www.sugarbush.com/mountain/conditions) · [Kicking Horse winter report](https://kickinghorseresort.com/conditions/snow-report/)

**Snow observations.** Schweitzer Basin and Butte supply independent station depth and temperature near Schweitzer and Crested Butte. On November 28 Aspen Mountain and Snowmass also supplied current operator base-depth reports, 33 cm and 46 cm respectively. The daily collector excluded zeros at the two closed mountains. Comparing predicted snow surfaces requires local trail reports for the same trail, date and hour. The eleven resorts count toward daily capture coverage from their first eligible issue window.

**Forecast delivery.** At 16:01 Pacific on November 28 the local service returned a fresh edition for all 55 playable resorts and three-day weather for all 183 other destinations. The eleven new resorts supplied nine modeled hours for each of 106 starting-area trails, covering 954 trail-hours. Both the latest URL and the edition-specific URL returned the same forecast at each resort. Schweitzer and Crested Butte supplied station readings. All eleven starting lifts showed unknown operating status at this check. The 16:00 Pacific weather reports arrived after the new resorts’ same-day opening windows. The daily scorecard keeps those missed openings visible.

**Local storage and provider load.** The eleven atlas, elevation and lazy-loaded sector packages add 1,678,791 bytes. The two compact replay packages total 964,678 bytes, including the saved weather. On the first complete refresh the publisher used 23 full-weather HTTP requests for 110 elevation points and ten directory requests for 183 destinations. All returned without HTTP 429. Full-versus-compact replays of all 55 resorts’ archived inputs produced identical hourly predictions. A full operating day’s allowance usage still needs measurement.

## Operating hours, night skiing and day-plan eligibility · December 6, 2026

All 55 playable resorts were audited for official daytime and night-skiing operating schedules. Previously, `server/resort-operations.mjs` and `server/opening-journal.mjs` hardcoded a `05:00–16:00` local polling window for every resort, cutting off live status polling at `16:00` even for resorts that operate late afternoon or night skiing. Each configured feed now uses `operationsPollingWindow(config)`: `05:00–16:00` local by default for the 35 day-only resorts, and `05:00–pollUntilHour` for the 18 configured-feed resorts with published night or twilight skiing (calling only operator endpoints, with zero additional Open-Meteo requests).

| Resort (`id`) | Region / TZ | Ops provider | Published daytime hours | Published night / twilight schedule | `pollUntilHour` |
| --- | --- | --- | --- | --- | ---: |
| Niseko United (`niseko-jp`) | Asia/Tokyo | `yukiyama` | `08:30–16:30` | `16:00–19:30` (Hirafu/Hanazono/Village `19:00`, Annupuri `19:30`) | `20` |
| Rusutsu Resort (`rusutsu-jp`) | Asia/Tokyo | `rusutsu` | `09:00–16:00` (`09:00–15:45` early) | `16:00–20:00` (West Mt., last ride `19:45`) | `20` |
| Cypress Mountain (`cypress-bc`) | America/Vancouver | `reportpal` | `09:00–16:00` | `17:00–22:00` daily (mid-Dec–late Mar) | `22` |
| Stevens Pass (`epic-stevens-pass-wa`) | America/Los_Angeles | `vail` | `09:00–16:00` | `15:00–22:00` Wed–Sun | `22` |
| The Summit at Snoqualmie (`ikon-snq`) | America/Los_Angeles | `reportpal` | `09:00–16:00` | Until `21:30–22:00` (Summit West/Central) | `22` |
| Alpental (`ikon-snq-alp`) | America/Los_Angeles | `reportpal` | `09:00–16:00` | Until `21:00–22:00` (select nights) | `22` |
| Brighton (`ikon-bri`) | America/Denver | `reportpal` | `09:00–16:00` | `16:00–21:00` (Mon–Sat / select nights) | `21` |
| Keystone (`epic-keystone-co`) | America/Denver | `vail` | `08:30–16:00` | `16:00–19:00` Fri–Sat & holidays | `19` |
| Steamboat (`ikon-sb`) | America/Denver | `alterra` | `08:30–16:00` | `17:30–20:30` Thu–Sun | `21` |
| Schweitzer (`ikon-szm`) | America/Los_Angeles | `alterra` | `09:00–15:30` | `15:00–19:00` twilight Fri–Sat & holidays | `19` |
| Snow Summit (`ikon-bbm-ss`) | America/Los_Angeles | `alterra` | `08:30–16:00` | `15:00–20:30` select Night Sessions | `21` |
| Snow Valley (`ikon-svmr`) | America/Los_Angeles | `alterra` | `09:00–16:00` | `15:00–20:30` select Night Sessions | `21` |
| Afton Alps (`epic-afton-alps-mn`) | America/Chicago | `vail` | `09:30–16:00` | `15:00–21:00` daily night skiing | `21` |
| Blue Mountain ON (`ikon-blm`) | America/Toronto | `alterra` | `09:00–16:00` | `15:30–21:00` (select nights / daily peak) | `21` |
| Boyne Mountain (`ikon-bmr`) | America/Detroit | `reportpal` | `09:00–16:30` | `17:00–21:00` (select nights) | `21` |
| The Highlands (`ikon-bhr`) | America/Detroit | `reportpal` | `09:00–16:30` | `17:00–21:00` Wed–Sat & holidays | `21` |
| Snowshoe (`ikon-sno`) | America/New_York | `alterra` | `09:00–16:30` | `16:30–21:00` (Silver Creek) | `21` |
| Sunday River (`ikon-srv`) | America/New_York | `reportpal` | `08:00/09:00–16:00` | `15:00–18:30` twilight Fri–Sat & holidays | `19` |
| Furano (`furano-jp`) | Asia/Tokyo | link-only | `08:30–16:00` | `16:00–18:00` / `19:30` wknds (Kitanomine) | n/a (unverified) |
| Zao Onsen (`zao-onsen-jp`) | Asia/Tokyo | link-only | `08:30–16:30` | `17:00–21:00` (Uwanodai) | n/a (unverified) |
| 35 day-only configured resorts | US / CA | `vail` / `alterra` / `reportpal` / `copper` / `rcr` / `aspen` | `08:00/08:30/09:00–15:30/16:00` | None (day-only) | `16` (default) |

**Route and day-plan eligibility rules:**
- `pollUntilHour` only controls live operator polling; static schedules never mark a lift or night session open. Only a fresh (`<= 60 min`, same local date) operator observation establishes verified lift hours or open/closed status.
- `buildDayPlan` clips hourly windows to fractional verified lift hours (for example Rusutsu `09:15–15:30` yields `08:00–09:15` closed, `09:15–15:30` eligible skiing, and `15:30–16:00` closed rather than dropping the entire `09:00` and `15:00` hours).
- Fresh observations spanning an hour boundary (for example observed at `09:50`, viewed at `10:05`) now apply to both the observation hour and the live current hour without projecting closures onto future hours.
- When verified primary lift hours extend past `16:00` (for example Niseko `08:30–16:30` or night skiing until `20:00–22:00`), the Day plan displays the verified hours explicitly while noting that the solar snow-surface model covers `08:00–16:00`. Stale or missing operator reports stay visibly unverified.

## Nakiska Bronze Chair and remaining map-gap audit · December 8, 2026

- **Nakiska (`epic-nakiska-ab`) — Bronze Chair / Sundance (`ops/BACKLOG.md`):**
  - **Geometry check (PASS):** In the installed `2026-11-23` atlas (`public/resort-networks/epic-nakiska-ab.json`), `Bronze Chair` (`8f70d49bff054eee42d76cdefa65080f28b1578a`, `[3094, 1092, 1500] → [2605, 941, 1577]`) pairs directly with the continuous 18-point easy run `Sundance` (`4419d89db369221996523550bb25cd70508ea4d0`, `[2608, 948, 1576] → [3106, 1100, 1499]`), measuring **`7.6 m` horizontal / `1.0 m` vertical** at the summit unload and **`14.4 m` horizontal / `1.0 m` vertical** at the base queue — well inside the `50 m` H / `20 m` V limits.
  - **Live operator check (STILL CLOSED):** The live RCR board (`https://skinakiska.com/refresh/refresh.php`, timestamped `DECEMBER 8, 2026 | 4:57am`, 3 lifts / 10 runs open) reports `GOLD CHAIR: OPEN`, `SILVER CHAIR: OPEN`, `MONSTER MAGIC CARPET: OPEN`, and **`BRONZE CHAIR: CLOSED`** (`OLYMPIC CHAIR: CLOSED`, scheduled Sat 10:00 am). Disposition: keep Bronze Chair unfeatured until Nakiska publishes a fresh Bronze Chair reopening; Gold Chair and Silver Chair remain the two featured laps.
  - **December 16, 2026 promotion (REOPENED & VERIFIED):** Live RCR board (`https://skinakiska.com/refresh/refresh.php`, `DECEMBER 16, 2026 | 4:25am`) published **`BRONZE CHAIR: OPEN | Closes at 4:30 pm`** (`Bronze Chair: Open from 9:30am till 4 pm`). Promoted **`Bronze Chair · Sundance`** (`8f70d49bff054eee42d76cdefa65080f28b1578a` / `4419d89db369221996523550bb25cd70508ea4d0`, `626 m`, `360 s` supplied ride time, top gap `7.6 m H / 1.1 m V`, base gap `14.4 m H / 0.8 m V`) via `scripts/connected-network-coverage.json` (`tests/resortImport.test.mjs` byte-for-byte replay intact). Physical return replays passed all three cohorts (`1/1` in `500 s`, `8/8` in `552 s`, `16/16` in `559 s`; `0` remote enqueues, `0` skipped approaches, 100% named checkpoints).
- **Four remaining lift-return gaps & S-chanf (unchanged on `2026-11-23` snapshot):**
  - `ikon-shig-hsy` (Higashitateyama — 2 lifts, 8 runs, `return: false`), `kr-konjiam` (Konjiam — 5 lifts, 7 runs, `ThinQ 2 → ixi-O` ends ~64 m from boarding), `kr-o2` (O₂ Resort — 3 lifts, 6 runs, `Happy` starts ~175 m from Cherry unload), `kr-welli-hilli-park` (Welli Hilli Park — 9 lifts, 1 mapped run `Superpipe D2`), and `ikon-stmz-s-chanf` (S-chanf — Bügls winter-sports zone only, no mapped lift or piste centerline) remain honestly blocked on upstream georeferenced OSM/source traces rather than fabricated connectors.

## Colorado return-route promotions · December 8, 2026

Re-auditing the three November 27–28 Colorado return-route exclusions on the existing pinned `2026-11-23` OpenSkiData maps (zero OSM edits or synthetic connectors) confirmed all three satisfy the `<= 50 m` horizontal / `<= 20 m` vertical terminal-access bounds and pass full `1`-, `8`-, and `16`-rider return replays with `0` stalls, `0` station penetrations, `0` sustained overlaps, `0` remote enqueues, and `100%` trail checkpoints under the current rider-routing and station-clearance engine:

| Resort (`id`) | Promoted featured lap | Lift ID → Run ID | Length | Top gap (H / V) | Bottom gap (H / V) | Replay (`1 / 8 / 16` riders) |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Copper Mountain (`ikon-cop`) | `Rendezvous · Union Park` | `cfd150896af41a8276367a619abad10372deaf50` → `ec3620cad56e5c6b3d412bde411c22361e918c65` | 991 m | `23.1 m / 3.1 m` | `37.9 m / 2.6 m` | `1/1` (584 s), `8/8` (666 s), `16/16` (667 s) · 0 issues |
| Copper Mountain (`ikon-cop`) | `Alpine · Far East` | `1ed94906d7e4f8784fe068315dc3bdf984a6536f` → `4cc042154c9e45793360c482807df61ca7ba18dc` | 1,663 m | `39.6 m / 7.8 m` | `35.8 m / 0.3 m` | `1/1` (1,028 s), `8/8` (1,152 s), `16/16` (1,151 s) · 0 issues |
| Arapahoe Basin (`ikon-aba`) | `Black Mountain Express · High Noon` | `7c65162757fd7a4e1764d5cc902603aaf5efb994` → `e6dc37237b685fdd1a24f2210304133beb1d2b62` | 952 m | `17.3 m / 0.8 m` | `45.2 m / 5.7 m` | `1/1` (413 s), `8/8` (471 s), `16/16` (473 s) · 0 issues |

All existing default areas (`Excelerator · Ptarmigan` at Copper, `Zuma Lift · Cooper` at Arapahoe Basin), terrain grids, and published map IDs are preserved byte-for-byte. Copper now offers **6** declared return laps and Arapahoe Basin offers **2**.
