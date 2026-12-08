# Catalog coverage and map alignment

November 30, 2026 · local release candidate

The catalog contains 287 entries across the Epic, Ikon and Korean directories. There are 264 distinct playable mountain packages, four direct links to named areas of Niseko, 18 group entries that lead to member resorts, and one terrain guide. Five playable mountains also have a member chooser. The staging build includes the entire directory and loads mountain assets when a visitor selects a ride. The previous public release list contains 32 packages. [Download the current per-resort results](resort-map-alignment.csv) · [Season tracker](pass-resort-tracker.md)

## What the checks measure

| Offline check | Result |
| --- | ---: |
| Default scenes registered to their own atlas and both lift terminals | 264 / 264 |
| Selectable runs and lifts that opened with a registered downhill trace | 25,147 / 25,147 |
| Selected downhill traces within one metre of the packaged source | 25,147 / 25,147 |
| Selectable uphill cable alignments within one metre of the packaged source | 4,108 / 4,108 |

The audit projects every source vertex into the ride scene's coordinate system. For cables, it compares equal-distance points along both polylines. A rider-selectable feature can represent one segment of a longer named course. Rider replays passed all 364 declared lift returns across 260 packages, including one solo and eight group riders per return. Four packages still have only mapped descents. The check requires each rider to pass the route checkpoints and physically rejoin the intended queue. At Snowmass, correcting the trail-entry tolerance allowed all eight Lunkerville riders to finish, up from six. [Per-area return replays](resort-return-replays.csv)

At Phoenix Pyeongchang and Mona Yongpyong, the reviewed one-way courses passed their solo, eight-rider and 16-rider replays. Refresh the per-resort table with `pnpm validate:map-alignment --catalog docs/resort-map-alignment.csv --pistes docs/operator-piste-comparison.csv` and `pnpm validate:resort-laps --all --geometry-only`. [Audit code](../scripts/validate-map-alignment.mjs) · [Original review by resort](resort-map-accuracy.html)

## Lift returns across the catalog

This pass added 15 tested routes at 13 mountains that had no declared lift return. Each new route passed with one, eight and 16 riders. The two existing lift links for Grand Hirafu and Niseko Village also passed and now carry a tested return. Annupuri and Hanazono still need mapped boarding approaches. The atlas identifies resorts with tested loops and leaves the individual run and lift selections available.

| Mountain | Newly replayed lift return |
| --- | --- |
| Cypress | Lions Express via Upper Bowen, Bowen Face, Lower Bowen and Collins |
| Breckenridge | Peak 8 via Park Lane |
| Furano | Kitanomine and Furano Zone |
| Heavenly | Big Easy via Easy Street |
| Winter Park | Mary Jane via Bluebell |
| Kirkwood | Bunny via Funny Bunny |
| Elysian Gangchon | A1 lift via Panda |
| Mammoth | Chair 8 via Swell and Blue Jay |
| Northstar | Comstock via Grouse Alley, Ax Handle and Cascades |
| Palisades Tahoe | Tucker via Pioneer |
| Rusutsu | Isola Gondola via Isola Grand |
| Whistler Blackcomb | Harmony 6 via Pika’s Traverse, Camel Hump East, Harmony Piste and Lower McConkey’s |
| Zao Onsen | Chuo No. 1 and No. 2 pairs |

Each new route keeps the reviewed lift and source trail vertices from the installed map edition. Existing area links retain their names and lift IDs. The Whistler route uses Pika’s Traverse, leaving the separate Little Whistler discrepancy for source review. Zao’s Chuo loops work independently of the incomplete Chuo–Juhyo itinerary. [Sources and route definitions](../config/reviewed-returns.json) · [All return replays](resort-return-replays.csv)

### The four remaining lift-return gaps

| Resort | What the source supports | Evidence still needed |
| --- | --- | --- |
| Higashitateyama | The Forest Course transfer reaches the Bunadaira Gondola across five mapped sections. | A continuous mapped route to Higashitateyama Gondola boarding. [Official course guide](https://shigakogen.co.jp/winter/course/) |
| Konjiam | ThinQ 1 and the combined ThinQ 2 to ixi-O descent now end on their mapped courses. The latter ends about 64 m from the configured boarding point. | A mapped station approach from the downhill finish. [Official slope map](https://m.konjiamresort.co.kr/ski/skiLift.dev) |
| O₂ Resort | Happy is playable from its mapped start. That point is about 175 m from Cherry’s unload point. | A rated continuous line from a verified servicing lift or a surveyed upper approach. [Official piste table](https://www.o2resort.com/SKI/slopeOpen.jsp) |
| Welli Hilli Park | The atlas lists the operator’s 19 piste and park entries and uses eight published lift times. D2 Superpipe has the only verified downhill line. | A dated centerline for a non-park descent and its access to the same lift. [Official piste guide](https://mapi.wellihillipark.com/webpage/ski/ski02.asp) · [Official lift guide](https://mapi.wellihillipark.com/webpage/ski/ski03.asp) |

### Forest Course transfer and Korean lift timings

The Forest Course transfer from Higashitateyama to Bunadaira follows 152 mapped vertices over **4,192 m** of horizontal descent. The audit checks exact geographic junctions before metre rounding, checks both terminals against the elevation grid and requires each test rider to reach the arrival lift and unload. All **89 riders** across the one-, eight- and 80-rider runs finished. The atlas also links the operator’s published connection report. [Central Area course guide](https://shigakogen.co.jp/winter/course/) · [Connection report](https://www.shigakogen.gr.jp/english/topics/shigakogen-ski-infomation.html)

| Measured descent | Modeled distance | Operator distance |
| --- | ---: | ---: |
| Konjiam · ThinQ 1 | 644 m | 548 m |
| Konjiam · ThinQ 2 to ixi-O | 1,590 m | 828 m + 757 m |
| O₂ · Happy | 2,095 m | 2,144 m |

Every one of the 75 solo and group test riders reached the measured finishes. O₂ uses its operator’s nominal six-minute Cherry and ten-and-a-half-minute Sweet Shuttle ride times. Welli Hilli uses published times for eight mapped lifts, including 2:34 for Delta and 4:45 for its gondola. O₂ and Welli Hilli piste searches include 31 operator-listed rows and show which entries have mapped geometry. [Konjiam piste guide](https://m.konjiamresort.co.kr/ski/skiLift.dev) · [O₂ piste specifications](https://www.o2resort.com/SKI/slopeOpen.jsp) · [O₂ lift table](https://www.o2resort.com/SKI/liftInfo.jsp) · [Welli Hilli piste guide](https://mapi.wellihillipark.com/webpage/ski/ski02.asp) · [Welli Hilli lift table](https://mapi.wellihillipark.com/webpage/ski/ski03.asp)

## Comparison with published trail maps

The baseline review checked 239 winter-map references covering 263 of the 264 playable mountains. It identified a distinctive trail or lift label on sheets for 228 mountains. These name matches establish which features appear on a published map. Measuring their positions requires geographic references. The municipal La Punt map confirms the platter lift and magic carpet. Engadin’s winter guide describes two family descents. The packaged map still contains one lift line and one downhill line. The extra features need geographic traces. [Baseline review](resort-map-accuracy.html) · [La Punt village map](https://api.engadin.ch/fileadmin/user_upload/2025_Ortsplan_La_Punt_Chamues-ch.pdf#page=1) · [Engadin winter guide](https://www.engadintourismus.ch/fileadmin/user_upload/Engazin_Magazin_Winter2025_Inhalt_DE_r.pdf#page=17)

### Mona Yongpyong and Phoenix Pyeongchang

The updated atlas incorporates ten revised surveyed lines at Mona and two previously missing expert runs at Phoenix, Paradise and Dizzy. The trail directory compares the operator's course length, drop and rating with the mapped section. It covers 20 alpine or park entries from Mona’s specifications and 17 from Phoenix, with 31 tied to specific surveyed paths. The six others have separate resort-list entries. Korean and English searches lead to the same reviewed course. [Measured results for all 37 entries](operator-piste-comparison.csv) · [Mona course guide](https://www.yongpyong.co.kr/mobile/eng/skiNboard/slopeInfo.do) · [Phoenix course specifications](https://www.phoenixhnr.co.kr/api/snowpark/slope)

| Named piste | Mapped distance | Operator distance | Mapped ride |
| --- | ---: | ---: | --- |
| Mona · Gold Fantastic | 1,858 m | 1,850 m | Two connected sections. Select the Gold lift to repeat the lap. |
| Mona · Gold Valley | 1,760 m | 1,850 m | Two sections to the base approach. The finish is 66 m from Gold boarding. |
| Mona · Rainbow Paradise | 4,415 m | 5,600 m | With the separate Dragon Plaza approach, the ride measures 5,012 m. |
| Phoenix · Panorama | 1,307 m | 1,450 m | Continue on Sparrow for a 2,076 m mapped descent. The overview separately quotes 2.4 km. |
| Phoenix · Paradise | 821 m | 912 m | This expert run shares a surveyed junction with Sparrow. The complete descent measures 1,590 m. |
| Phoenix · Valley | 1,223 m | 1,110 m | Continue on Penguin for a 1,795 m mapped descent. |

All 150 test riders passed the checkpoints and reached the finish across these six rides, in separate groups of one, eight and 16. All 25 riders in the Gold Fantastic lift-return tests also reached the correct queue. Its two station approaches measure 43 and 49 m horizontally and under 1.5 m vertically, within the shared 50 m and 20 m limits. The exact operator endpoints for Rainbow Paradise and Panorama remain unresolved. Published lengths never extend the geometry. [Phoenix overview](https://www.phoenixhnr.co.kr/en/static/pyeongchang/snowpark/slope-lift) · [Mona slope specifications](https://www.yongpyong.co.kr/kor/skiNboard/introduce.do)

### Missing resort memberships across the catalog

The November 23 source export contains downhill ways with no assigned resort. A scan across all 264 playable mountains found 1,126 distinct such ways whose endpoints meet mapped pistes. Those produced 1,149 possible resort memberships, including shared ski domains. The release restores **103 previously unrepresented operator-listed lines across 29 mountains**. Each has an exact listing-name match, a unique resort, two mapped endpoints at matching heights, a rated downhill centerline and a path inside the existing terrain grid. Three lines use a named lift station as one endpoint. Grand Reverse and Upper Stein are at Aspen Highlands, and Skyline is at Mammoth. These checks apply to a fixed snapshot. The review CSV records the missing evidence for each remaining candidate. Opening status and lift access require separate evidence. [Review queue with individual source links](unassigned-piste-review.csv) · [Snapshot membership pins](../config/piste-membership.json)

#### December 8, 2026 audit of remaining review rows

All 1,046 remaining `"Needs review"` candidates were audited against the installed network atlases (`public/resort-networks/*.json`), terrain grid bounds, operator listings, and OSM way geometry:

- **11 two-end, single-package, exact-listed candidates on the `2026-11-23` snapshot (`0` additional restorations without loosening membership gates):**
  - **5 excluded duplicates** already represented by the same named run in the installed atlas: Kicking Horse `Sluiceway` (`way/316623724`), Stevens Pass `Corona Bowl` (`way/386638941`), and Aspen Mountain `Glade #1` (`way/1049271339`) and `Ridge of Bell` (`way/1049271311`, `way/1049271327`).
  - **3 extend outside the packaged terrain grid bounds:** Stevens Pass `Lower Terminal` (`way/992722424`, 17/27 nodes out of bounds), Loon `Lower Walking Boss Woods` (`way/1360454248`, 6/21 nodes out of bounds), and Stratton `Test Pilot` (`way/885645018`, 5/20 nodes out of bounds).
  - **2 are two-node straight chords** failing the 3-vertex centerline requirement: Aspen Highlands `Audacious` (`way/772755587`, also `piste:difficulty=extreme`) and Sugarloaf `Misery Whip` (`way/141016730`).
  - **1 fails only the rating filter (`piste:difficulty=extreme`):** Big Sky `Jack Creek` (`way/1467806475`, 14 nodes, in bounds, 2 touching ends, exact operator listing under Headwaters Area); requires an explicit `extreme`-grade policy and extraction from the full `2026-11-23` OpenSkiData 3D export.
- **10 two-end, single-package, exact-listed candidates on `2026-11-26` packages (Breckenridge ×5, Solitude ×4, Winter Park ×1):**
  - **1 excluded duplicate:** Breckenridge `Spitfire` (`way/777194845`) is already present in `epic-breckenridge-co.json`.
  - **2 shifted endpoints on `2026-11-26`:** Breckenridge `Goodbye Girl` (`way/128932722`, start 3.6 m from nearest mapped run) and `Mach 1` (`way/128932721`, start 2.0 m from nearest mapped run) confirm why cross-snapshot coordinates cannot be imported without the matching `2026-11-26` export.
  - **7 structurally clean candidates awaiting a full `2026-11-26` OpenSkiData 3D archive** (all ≥5 nodes, in bounds, rated `advanced`/`expert`, 2 touching ends on the installed `2026-11-26` atlases): Breckenridge `Devils Crotch` (`way/329393804`) and `Southern Cross` (`way/128932120`); Solitude `Cathedral Cirque` (`way/618358881`), `Here Be Dragons` (`way/618586009`), `Navarone` (`way/618586010`), and `Powderhorn Cirque` (`way/618358887`); and Winter Park `Belle Fourche` (`way/1032351494`).
- **3 two-end exact-listed shared-boundary candidates:** Solitude `Corner Chute` (`way/618365029`, listed by Solitude, touches Brighton at 1 end, `2026-11-26`) and Palisades Tahoe `D6` (`way/909851415`) / `D7` (`way/909851413`, listed under Summit Peak in `palisades-tahoe`, touch both `palisades-tahoe` and `ikon-sqa-am` at 2 ends).
- **Remaining 1,022 candidates:** 156 one-end exact-listed single-package rows (119 needing unmatched-end or lift-station verification, 31 also on `2026-11-26` packages, 6 lacking 3D downhill geometry), 9 one-end exact-listed shared-boundary rows, and 857 rows without a matching operator listing. After excluding the 6 verified duplicates, the review queue stands at **103 Restored, 6 Excluded, and 1,040 Needs review**.

## Six corrected opening scenes

Each opening now uses the same versioned trail, lift and elevation data as its whole-mountain map. At June, the 1.89 km Sunrise descent meets both J7 terminals and all nine replay riders returned to J7. Historical skier reports retain their original trail identifiers. Distances below are the trail-length-weighted 95th percentile for samples taken at intervals of at most 20 metres across the mapped portions of the opening scene. The before and after scenes can include different nearby trails.

| Resort | Featured trail | Horizontal offset from packaged atlas, before → after | Elevation difference from packaged grid, before → after |
| --- | --- | ---: | ---: |
| Cypress | Collins | 214.6 → <0.1 m | 4.4 → 0.5 m |
| June Mountain | Sunrise | 144.9 → <0.1 m | 3.1 → 0.3 m |
| Northstar | Goldmine | 166.1 → <0.1 m | 6.3 → 0.5 m |
| Palisades Tahoe | Easy Street | 11.1 → <0.1 m | 9.6 → 0.7 m |
| Rusutsu | Isola Grand | 1.9 → <0.1 m | 41.9 → 1.4 m |
| Whistler Blackcomb | Harmony Ridge | 256.2 → <0.1 m | 8.3 → 0.8 m |

An independent comparison uses the operator’s published GIS geometry at Whistler. Samples taken along the playable Harmony Ridge line at intervals of at most 15 m gave a 95th percentile offset of **321.8 m before and 18.6 m after**. Another source segment labeled Little Whistler still has a 121.6 m offset to the operator’s line. These one-directional distances describe the named sections checked. Agreement with the app’s atlas alone leaves errors in the source map undetected. [Whistler Blackcomb's public map](https://www.whistlerblackcomb.com/the-mountain/about-the-mountain/trail-maps.aspx)

## S-chanf

The local guide shows the 54,366 m² designated Bügls winter-sports zone, alongside surrounding terrain sampled every six metres from Switzerland’s two-metre elevation product. The source polygon is municipal code 84110. Neighboring Nordic corridors carry a different code, 84111. The operator confirms a pony lift and a beginner hill. Swiss federal aerial imagery confirms the terrain within the designated zone. The imagery and operator map leave the tow alignment and downhill endpoints unresolved. [Municipal zoning record](https://oereblex.gr.ch/api/geolinks/4040.html) · [swissALTI3D](https://www.swisstopo.admin.ch/en/height-model-swissalti3d) · [SWISSIMAGE orthophotos](https://www.swisstopo.admin.ch/en/orthophotos-swissimage-10-cm) · [Engadin operator guide](https://www.engadin.ch/en/guide/mountains-railways/small-ski-resorts/buegls-ski-lift-in-s-chanf)

## December 8, 2026 audit of remaining return gaps and Korean operator pistes

All five remaining map-geometry gaps and the Korean operator piste discrepancies were re-audited on December 8, 2026 against the installed atlases and live read-only OpenStreetMap API v0.6 queries (`api.openstreetmap.org/api/0.6/map.json`). No synthetic connectors or unverified bindings were added.

### Remaining five catalog geometry and lift-return gaps

| Resort (`id`) | Queried OSM bbox (`w,s,e,n`) | Live OSM state (`2026-12-08`) | Measured gap & disposition |
| --- | --- | --- | --- |
| Higashitateyama (`ikon-shig-hsy`) | `138.494,36.722,138.525,36.738` | `way/91658523` (v6 `2026-03-21`), `way/456207431` Olympic Course (v5 `2026-03-21`, 28 nodes), `way/456207436` (v6 `2026-10-01`, 28 nodes); 0 edits since `2026-10-01` | Olympic Course starts `127.5 m H / -7.1 m V` from Higashitateyama Gondola summit unload and ends `484.5 m H / +143.3 m V` above base; nearest downhill way (`way/456207436`) ends `225.7 m H` from gondola boarding (`> 50 m` limit). **Blocked on upstream boarding approach.** |
| Konjiam (`kr-konjiam`) | `127.278,37.336,127.298,37.353` | 4 lifts (`way/486063094`, `945151678`, `945151680`, `945151682`), 3 unrated lines (`way/469518151`, `826463998`, `826464000`, all `diff=none`); 0 edits since `2025-12-26` | `ThinQ 2 → ixi-O` (`ca4e375b96`) starts `37.7 m H / +15.9 m V` from unload and ends **`64.3 m H / -6.0 m V`** from boarding (`14.3 m` past `50 m` limit); `ThinQ 1` ends `267.6 m H / +45.5 m V` above base. **Blocked on upstream base approach.** |
| O₂ Resort (`kr-o2`) | `128.922,37.175,128.948,37.198` | 3 lifts (`way/791217770`/`791217774`/`791217775`, latest `2026-11-03`), 6 unnamed unrated lines (`way/823362866`–`823362871`, all v1 `2020-07-06`), 6 unrated polygons | `Happy` (`64d1aaf0eb`) starts **`174.9 m H / +1.4 m V`** from Cherry (`7e5dc42445`) unload (bottom `45.2 m H / -17.8 m V` to Cherry; `19.0 m H` to Sweet Shuttle, whose summit is `904.8 m H` away). **Blocked on upstream rated upper approach.** |
| Welli Hilli Park (`kr-welli-hilli-park`) | `128.240,37.480,128.265,37.498` | 9 lifts (`way/1036240367`–`1036272167`, latest `2026-08-10`), 1 downhill line (`way/1037974232` `하프파이프` / `Superpipe D2`, v1 `2022-03-07`, 5 nodes, `diff=none`), 18 unrated closed polygons (`way/1036240365`–`1036266353`) | `Superpipe D2` (`9168cbb6ad`) sits `188.8 m H / -21.6 m V` from Delta unload and `60.2 m H / +6.2 m V` from Delta boarding; all 18 alpine pistes lack LineString centerlines and ratings in OSM. **Blocked on upstream alpine centerlines.** |
| S-chanf · Bügls (`ikon-stmz-s-chanf`) | `9.976,46.605,9.998,46.618` | `0` `aerialway` ways and `0` `piste:type=downhill` ways (only 15 `nordic`/`hike` ways including `way/1130698153` and `way/1384788854` named `Bügls`) | No georeferenced alpine lift or downhill trail trace exists upstream. **Terrain guide retained honestly.** |

### Korean operator endpoints and six unmatched piste/park entries (`operator-piste-comparison.csv`)

- **Rainbow Paradise (`ikon-mnyp`, published `5,600 m` / `702 m` drop):** Live OSM `way/533233476` remains `v8` (`2026-11-29`, 169 nodes, `4,415 m` / `649 m` drop; `5,012 m` with unnamed base piste `way/1586249894`, updated to `v2` on `2026-12-02` with 39 nodes, still untagged/unnamed). Mona’s published table omits georeferenced endpoints; exact operator start/finish remains unresolved.
- **Panorama (`kr-phoenix-pyeongchang`, published `1,450 m` / `390 m` drop; overview `2.4 km`):** Live OSM `way/334275339` remains `v6` (`2017-10-20`, 18 nodes, `1,307 m` / `249 m` drop; `2,076 m` continuing on Sparrow). Exact operator endpoints remain unresolved without georeferenced course pins.
- **Six unmatched operator entries (`Mapped sections = 0`, all retained as separate searchable resort-list rows without forced bindings):**
  1. `ikon-mnyp` · **`Dragon Park` (`드래곤파크`, Park, `500 m` / `108 m`):** Absent from live OSM (0 matching ways or `snow_park` centerlines).
  2. `kr-phoenix-pyeongchang` · **`Kiwi` (`키위`, Intermediate, `550 m` / `127.5 m`):** Upstream OSM mistagging — `way/334275342` (v7 `2025-08-05`, 9 nodes, `970 m` / `278 m` drop) carries Korean `name="챔피언(중급)"` (`Champion`, matching published `960 m` / `277 m`) alongside a conflicting `name:en="Kiwi"`; no separate `550 m` Kiwi way exists in OSM.
  3. `kr-phoenix-pyeongchang` · **`Moguls` (`모글(MO)`, Expert, `319 m` / `109.85 m`):** OSM `way/334275689` (`모글(상급)` / `Mogul`, v6 `2025-08-05`, 4 nodes) measures `492 m` / `142 m` drop (+54% length / +32 m vertical vs the `319 m` mogul course); kept selectable independently on the atlas without a false 1:1 survey binding.
  4. `kr-phoenix-pyeongchang` · **`ExtremePark(KickerZone)` (`익스트림 파크(킥커 존)`, Park, `765 m` / `126 m`):** OSM `way/334275682` (`익스트림파크(보드파크)`, v5 `2017-10-20`) is a degenerate 2-node straight chord (`182 m` / `28 m` drop), failing both 3-vertex geometry and the `765 m` specification.
  5. `kr-phoenix-pyeongchang` · **`ExtremePark(ParkZone)` (`익스트림 파크(파크 존)`, Park, `765 m` / `126 m`):** No separate ParkZone centerline exists in live OSM.
  6. `kr-phoenix-pyeongchang` · **`Halfpipe` (`하프파이프(HP)`, Park, `168 m` / `50.56 m`):** OSM `way/1420120608` (`하프파이프(보드파크)` / `half pipe`, v1 `2025-08-05`, 4 nodes, `diff=novice`) spans `439 m` / `98 m` drop (2.6× length / 1.9× vertical vs the `168 m` venue); kept selectable independently on the atlas without a false 1:1 venue binding.
