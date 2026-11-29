# Rider routing across playable resorts

The November 28 local replay covered the 23 named areas in the 19 public map packages. Fifteen areas now pass the complete lap check, up from twelve. All nine designated public returns passed in both versions. Each of the three areas with a group-routing failure also returned the full 32-rider crowd to its starting chair. These are results from the simulator. Field validation of descent times and winter access requires independent observations.

## What changed

At unload and at trail junctions, autonomous riders can choose among downhill paths that reach an open lift. The terrain engine works backward from eligible station approaches through the directed trail junctions. It caches each set of open lifts. When a chosen side trail needs a turn, the rider steers toward the actual crossing and must reach it before changing trails. Other open chairs remain options. The same required turns work when a skier advances the clock. Where a mapped trail ends near a station, the rider can approach from the mapped station pin if the drawn queue is on its far side. The 50 m horizontal and 20 m vertical access limits are unchanged.

## What the rider traces showed

- **Furano Zone.** Four of eight riders selected Sailer immediately and stopped at its lower end. The station was 42 m away, but the drawn queue was outside its search radius. Three other riders passed within 2 m of the junction used by a successful rider without taking it. The eighth chose another trail on unloading and reached its end. The corrected group used Sailer, Shirakaba and connecting lines.
- **Grand Hirafu.** Five of eight riders returned on Family. One unsuccessful rider switched to Sennoki 25 seconds after unloading. Two took a different run 2 seconds after unloading. The corrected replay retained routes through Sennoki and Super and returned all eight.
- **Niseko Village.** One rider switched from Cruiser to Koguma 26 seconds after unloading and missed the downhill merge. The corrected rider still chose Koguma, physically crossed back onto Cruiser, and reached the Banzai queue.

The diagnostic record includes the first differing trail choice or missed junction for each of the twelve unsuccessful eight-rider cases and the 53 unsuccessful crowded cases. It compares each failure with a successful baseline rider on the same map. Coordinates are local metres and times start at chair unloading. A first differing choice identifies where two traces separate. The observed terminal outcome establishes whether a rider subsequently reached a chair. [Per-rider comparisons](../ops/shared-rider-routing/first-divergences.json)

A separate test isolated the final 30 m of trail at two stations. In the baseline, both riders reached the trail end without starting an approach. With the correction, the rider on Sailer joined Downhill Romance No. 2 and the rider on a Zao side trail joined Shobunuma Pair, an alternate chair. The latter verifies access to Shobunuma only. The full Juhyo Summit return still has a gap. [Baseline](../ops/shared-rider-routing/terminal-before.json) · [Corrected station approaches](../ops/shared-rider-routing/terminal-after.json)

## Public replay scorecard

The same local maps, bluebird scenario, deterministic population initialization, 30 Hz replay calls, and area-specific stopping limits were used before and after. Each cell counts arrivals at the original chair out of one solo rider plus eight group riders. The replay samples the incoming rider position before the lift assigns a corral slot. Named return routes also require every rider to cross the quarter, middle and three-quarter checkpoints inside the trail. A corridor gap can keep an area unresolved even when riders use another line to reach the chair.

| Area | Before, of 9 | After, of 9 | Return check |
|---|---:|---:|---|
| Peak 8 · Park Lane | 9 | 9 | Passed |
| La Pasay → Moneyeu → Moneyeu, Pissevache | 9 | 9 | Passed |
| Dercum Mountain · Scout | 9 | 9 | Passed |
| A51 · Main Street | 9 | 9 | Passed |
| Mountain House · Learning Area | 9 | 9 | Passed |
| Furano Zone | 1 | 9 | Passed |
| Kitanomine Zone | 9 | 9 | Passed |
| Snake Creek Express · Sunshine | 9 | 9 | Passed |
| Heaven's Sake → Inferno | 9 | 9 | Passed |
| Sunrise · Roller Coaster | 9 | 9 | Passed |
| Link · Easy Street | 9 | 9 | Passed |
| Apex Express · TBD | 9 | 9 | Passed |
| Mary Jane · Bluebell | 9 | 9 | Passed |
| Grand Hirafu | 6 | 9 | Passed |
| Hanazono | 0 | 9 | Map gap |
| Niseko Village | 8 | 9 | Passed |
| Annupuri | 2 | 9 | Map gap |
| Uwanodai | 0 | 0 | Map gap |
| Chuo | 9 | 9 | Map gap |
| Paradise | 0 | 0 | Map gap |
| Juhyo Summit | 0 | 0 | Map gap |
| Utopia | 1 | 9 | Map gap |
| Yokokura & Omori | 0 | 0 | Map gap |

| Crowded area | Before, of 32 | After, of 32 |
|---|---:|---:|
| Furano Zone | 1 | 32 |
| Grand Hirafu | 13 | 32 |
| Niseko Village | 29 | 32 |

Across the 207 public-area attempts, same-chair arrivals rose from 135 to 171. Open-ended trail finishes fell from 72 to 36. The 96 crowded attempts rose from 43 to 96 returns. Neither version recorded an alternate chair, a stationary stall, a skipped approach or a remote enqueue in those comparisons. A separate 64-rider Canyon Express replay included three returns to another chair. It recorded zero invalid trail switches, bypassed approaches or flagged descents.

## Runtime on the test Mac

The instrumented 23-area replay took 28.45 seconds before and 23.78 seconds after. It ran 1,152,661 simulation steps before and 928,906 after because a cohort stops once everyone returns. The three 32-rider replays took 6.70 seconds before and 3.63 seconds after. [Detailed scores](../ops/shared-rider-routing/scorecard.json)

For a fixed workload, each 32-rider scenario warmed up for 60 simulated seconds, then ran 18,000 steps (ten simulated minutes) with diagnostics off. Across three alternating runs per build, the median total for the three affected areas rose from 2.46 to 4.64 seconds. At the end of each baseline run, 62 of 96 riders had stopped permanently. All 96 were still in circulation in the corrected run. A separate Keystone Scout control kept all 32 riders in circulation in both versions and measured 1.63 versus 1.75 seconds. These are local wall times with other host activity possible. They do not measure browser frame rate. [Fixed-duration runs](../ops/shared-rider-routing/fixed-runtime.json) · [Keystone control](../ops/shared-rider-routing/control-runtime.json)

### Sustained crowd benchmark

Run `pnpm benchmark:crowd 32` or `pnpm benchmark:crowd 160` for a fixed-duration comparison. For each of Furano Zone, Grand Hirafu, Niseko Village and Keystone Scout, the benchmark warms up for one simulated minute and measures ten more at 30 steps per second. Every minute it hashes rider state, chair traffic, surface wear and the congestion overlay outside the timed interval. Compare digests for the same rider count and area when checking an engine change.

Near misses now activate only the affected portions of the 128 × 128 congestion grid. The renderer uploads changed overlay pixels on its usual texture cadence even when the underlying snow is stationary. In a Furano recording with 63 incident stamps, the update loop visited 89,080 cells across 19,800 steps, down from 112,328,704. Every frame produced identical RGBA bytes. The isolated heatmap replay took a median 2.5 ms against 249 ms over five runs per implementation. The full 23-area public routing replay and the 64-rider Canyon lap audit reproduced the previous results. [Measured workloads](../ops/crowd-performance/summary.json)

After the test suites exited, three runs per build and crowd size measured the following total engine time across the four areas on the same Mac. Every run completed 18,000 timed steps per area. All ten per-minute state samples matched at each area and rider count.

| Riders per area | Previous median | Optimized median | Reduction |
|---|---:|---:|---:|
| 32 | 4.320 s | 4.145 s | 4.1% |
| 160 | 15.479 s | 14.451 s | 6.6% |

The figures measure simulation work in Node. Individual area timings varied, and browser frame rate was outside this benchmark. [Per-area runs](../ops/crowd-performance/quiet.json)

## Catalog coverage

The shared geometry check processed all 252 playable maps and their 351 named areas. Of those, 237 maps declare at least one return. All 336 declared routes passed with one and eight riders, for 3,024 physical queue returns with the named checkpoints crossed in sequence. The other 15 maps have no declared return, including nine with no named area. They remain visible as untested. [Catalog geometry](../ops/shared-rider-routing/catalog-geometry.json) · [Declared return replays](../ops/shared-rider-routing/catalog-final.json)

Outside the public set, the Higashitateyama Olympic Course in Shiga Kogen also has two flagged gaps. The upper station is 127.5 m from the line and the base is 484.5 m away with 142.5 m of elevation difference. It needs a sourced upper access and a continuous lower connection, or a different mapped destination. The on-demand map baker accepted the current exploratory area, rejected an attempted return declaration on a test copy and preserved all 198 prior output files.

## Eight public routes still need source evidence

| Area | Mapped gap | Evidence or engineering needed |
|---|---|---|
| Hanazono | 53.4 m to Hanazono Quad #3 base | Verify the end of Youtei Sunset and the winter access to the queue. Several simulated returns used a different line. Replay the named corridor after verification. |
| Annupuri | 93.8 m to Jumbo Pair #3 base | Identify a continuous lower Utopia connector or a different sourced descent to the chair. |
| Uwanodai | 59.5 m to Sunrise Pair base | Identify the unnamed piste and trace its connection to the boarding area. |
| Chuo | 55.2 m to Chuo No. 1 Pair base | Verify the final approach from Chuo Slope, then repeat the corridor check. Only three of eight group riders completed all primary-trail checkpoints. |
| Paradise | 53.3 m to Paradise Pair A/B base | Source the last section or winter approach from Paradise Bypass. |
| Juhyo Summit | 1,398.8 m horizontally and 200.8 m vertically from the summit-line base | Establish a full downhill itinerary to the boarding station or document the actual destination of this one-way descent. |
| Utopia | 81.0 m from the upper terminal of Utopia No. 1 Pair | Identify a mapped unload-to-trail connection before describing the area as a return. |
| Yokokura & Omori | 187.0 m horizontally and 25.2 m vertically from Yokokura No. 2 Pair base | Identify the descent and its lower connecting trail. Recheck elevations and queue access. |

All eight are exploratory areas. The replay granted zero new map declarations. [Source map and transfer history](resort-map-coverage.md) · [Onboarding commands](resort-onboarding.md#return-route-checks)
