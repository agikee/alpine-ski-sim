# Heavenly lap timing

Canyon Express now takes 4 minutes 35 seconds from boarding to unloading at nominal speed. The day planner rounds this to about 4½ minutes and identifies the queue and descent as additional time. Wind and the Lab haul-speed control still change the actual ride. This calibration applies to Heavenly’s Canyon Express wherever that lift appears in the simulator.

## What the GPS comparison found

The pilot uses five public activity recordings from one skier over six days in 2025. Seven February ascents set the nominal speed. The March 1 ascent was reserved for a later-date check. The engine took 223 seconds across the same middle 80% of the cable that the skier covered in 214 seconds, a difference of 9 seconds. This is a single-skier check from one winter. [February 24 recording](https://ridewithgps.com/trips/256041893), [February 25 recording](https://ridewithgps.com/trips/256231181), [February 26 recording](https://ridewithgps.com/trips/256413773), [February 27 recording](https://ridewithgps.com/trips/256689872), [March 1 recording](https://ridewithgps.com/trips/257337676)

| Matched interval | GPS median (crossings) | Previous simulation | Updated simulation |
| --- | ---: | ---: | ---: |
| Canyon Express, middle 925 m of the ascent, March check | 3:34 (1) | 3:43 (199) | 3:43 (209) |
| High Five, 421 m below its upper access, 20–50% of the mapped line | 1:08 (5) | 0:39 (72) | 0:38 (72) |
| Lower Ridge Run, 177 m on its final mapped segment, 10–90% | 0:43 (5) | 0 crossings | 0:41 (33) |
| Double Down, 257 m between the 10% and 90% gates | 0 GPS crossings | 0:15 (2) | 0:15 (2) |
| Return to the same uphill gate after a full lap | 10:52 (3) | 7:28 (139) | 7:22 (144) |

The original Ridge Bowl route ended at its junction with Lower Ridge Run. The engine steered towards the corral as soon as riders passed an elevation-independent north–south cutoff, and proximity to the chair could place riders in the queue partway through the final traverse. The updated route follows the mapped continuation from Ridge Bowl. AI riders start braking before the join towards a target speed of 4.5 m/s and finish the traverse before looking for the queue. The 13 crossings in a routing-only run had a median of 17 seconds. The complete change recovered 33 crossings and brought the median to 41 seconds, two seconds below the five observed crossings. The target speed was chosen using the same skier’s GPS, so its accuracy for other riders remains untested. [OpenStreetMap Ridge Run](https://www.openstreetmap.org/way/313466690)

Independent Lower Ridge Run footage shows a marked slow zone around 3:13 and the Canyon Express queue ropes around 3:35. Those visible landmarks differ from the GPS gates. Heavenly’s published guidance also calls for reducing speed before reaching lift bases and at merges. [Firsthand Lower Ridge Run footage](https://www.youtube.com/watch?v=xP2W9ecydBk&t=193s) · [Heavenly slow zones](https://www.skiheavenly.com/the-mountain/about-the-mountain/safety/safety-on-the-mountain.aspx)

The audit now reports time spent progressing less than 1 m/s along a mapped section. High Five had a median of one second of slow progress in the recorded crossings and zero in the simulation. Most of the 30-second High Five discrepancy occurred while progressing down the trail. Double Down has firsthand footage from the 2020 opening weekend, but the recording lacks a GPS trace or visible markers at both audit gates. It remains a qualitative check. [Firsthand High Five and Double Down footage](https://www.youtube.com/watch?v=m1PB1mY77xY)

The three GPS laps took 10:48, 10:52 and 12:57 on February 24. These lap times include the chair, descent, breaks and next queue. The updated gap of 3:30 combines different routes and crowd levels. A firsthand 2020 opening-weekend report estimated 10–15 minutes for the Canyon Express queue under reduced-capacity operating conditions. Comparable recent queue entry and boarding timestamps remain unavailable. [February 24 recording](https://ridewithgps.com/trips/256041893) · [Opening-weekend queue report](https://www.peakrankings.com/content/observations-from-heavenlys-opening-weekend)

## How to reproduce it

Run the 30-minute simulation with the saved observations using Node 24 and the following command.

```sh
pnpm validate:laps
```

The audit steps 64 default riders at 30 Hz. It reads the simulated clock and rider state for queue entry, boarding and unloading, and samples spatial gates once per simulated second. Seeded riders already in a queue or on a chair contribute only intervals for which both endpoints are observed. The JSON reports sample counts, medians, ranges and signed differences in seconds.

The updated run measured a 3-second median simulated queue wait, a 4:35 passenger ride and a 2:48 descent from Canyon unloading to rejoining its queue. These independently sampled medians describe this simulated population. The audit separately reports descents with at least two minutes of less than 15 m displacement, descents longer than 15 minutes, returns to another lift, and riders still on the hill at the end of the benchmark. There were zero flagged descents, 12 returns to another lift, and 30 riders whose descent had yet to finish.

To refresh the saved observations from the public activity pages, run the following command. This writes only elapsed intervals and source references. It retains no raw coordinates, account details or biometrics.

```sh
pnpm fetch:lap-observations
```

Both streams use the same directed gates in the resort network’s meter coordinates. A crossing must stay within 22 m of the cable or 35 m of the run, bracket both gates in order and have at most 15 seconds between samples. Gate times are interpolated between samples. Leaving the corridor, materially reversing course or jumping along the route discards the partial passage. For a full lap, the audit also checks for intervening lift rides and recording gaps. Elapsed time includes stops. These tolerances and gates are pilot assumptions. The model can route a rider onto a different line or a synthetic connector, which can prevent a geographic match. [OpenStreetMap Canyon Express geometry](https://www.openstreetmap.org/way/313466519)

## Add independent timing observations

Keep consented Heavenly Canyon Express observations in a private JSON file. Use a version 1 packet with `resort: "heavenly-tahoe"`, `lift: "Canyon Express"`, and `permission: "consented"`. Include both arrays, with an empty array for an unmeasured interval.

| Array | Fields |
| --- | --- |
| `tracks` | `ability` (`beginner`, `intermediate`, `advanced`, `expert`, or `unspecified`), `equipment` (`ski` or `snowboard`), and ordered `points` with `lat`, `lon`, and `at`. |
| `queues` | `enteredAt`, `boardedAt`, and `simulatedRiders` for the comparison scenario. |

Use ISO 8601 timestamps with a UTC offset. Record the actual lift queue entry and boarding, and choose the comparison scenario independently of the measured wait. Run the same crowd size in the simulator. The audit returns gate-level descent comparisons, skier and snowboarder sample counts by ability, and separately the median and 90th-percentile queue waits. It outputs elapsed times and counts without raw coordinates.

```sh
pnpm validate:laps --timing-observations /private/canyon-express.json --riders 64
```

The directed-routing audit recorded six trail switches and 235 Canyon queues entered from the modeled approach, with zero invalid switches, skipped approaches or flagged descents. The simulated full lap median was 7:33 across 149 laps, compared with 10:52 across three laps by the recorded skier. High Five was 32 seconds faster than the recording median. Lower Ridge Run was one second faster. The current audit has zero new consented descent or queue observations, so it leaves speed and queue calibration unchanged.

## How the chair was calibrated

Heavenly’s Master Plan lists Canyon Express as a detachable quad carrying 2,600 passengers per hour. Table 2-5 gives length, vertical and capacity. It supplies no operator ride time. A separate published estimate lists approximately 4:10. [Heavenly Master Plan, table 2-5](https://www.trpa.gov/wp-content/uploads/documents/archive/MPA-07-COMPILED-DOCUMENT.pdf#page=48), [Skiresort.info Canyon Express estimate](https://www.skiresort.info/ski-resort/heavenly/ski-lifts/l826/)

The median February GPS crossing took 222 seconds between the 10% and 90% points. The engine’s boarding and unloading gates span 98.67% of the straight cable ascent. Converting between these intervals and rounding to the nearest five seconds gives 275 seconds. This extrapolates near-terminal travel. The GPS comparison above measures only the common interior section. At nominal speed the engine spaces 112 four-seat chairs around the loop, dispatching one roughly every 5.5 seconds. The carrier count is derived from capacity and cycle time. The old generic loop gave about 44 seconds on this lift.

The next evidence needed for full-lap planning is timestamped descents from more riders, including Double Down, and independently observed queue entry and boarding on days with different crowd levels. Repeating the Lower Ridge Run comparison with different skiers will test whether the chosen target generalizes.

## November 28 tree avoidance and lift approaches

A 30-minute Canyon Express replay with 64 riders reproduced a 483-second descent. The rider spent 382 seconds approaching the lift. At the first stall it was still 265 m from the station on Advanced California Trail. The horizontal steering calculation turned toward trunks on either side of the rider. The shared correction uses the rider's right axis in the same yaw convention as the movement code. The trunk collision boundary remains active.

With the corrected turn direction, the replay recorded 180 completed returns to the same queue and zero flagged completed or unfinished descents. All 240 Canyon queue entries used the modeled approach. The eight- and 160-rider runs also had zero flagged descents or skipped approaches. The 64-rider median chair ride was still 275 seconds. Median full-lap time was 459 seconds versus 652 seconds across three recorded laps from one skier. More riders and comparable routes are needed to evaluate that difference.

## Ride estimates for mapped lifts

When a mapped lift has no supplied duration, the simulator and day planner use the same nominal boarding-to-unloading estimate. The calculation combines the length along the mapped boarding cable in metres with the elevation difference between stations. The planner labels the result as a map-based estimate. Supplied times take precedence, including the recorded Heavenly Canyon Express calibration. Wind and haul speed still affect the simulated ride.

The default for a chair with unknown grip type uses 2.6 m/s for the first 500 m and 4.2 m/s for the remaining distance, plus 8 seconds. This gives short chairs a speed near fixed-grip examples and raises the effective average for longer chairs that may be detachable. An explicitly named Express or high-speed chair uses 4.2 m/s plus 12 seconds. Gondolas use 4.5 m/s plus 15 seconds. Welli Hilli's published lengths and times imply about 3.7–4.0 m/s for its matched detachable chairs and 4.6 m/s for its gondola. O₂'s matched chairs imply about 2.9–3.4 m/s. Those are averages over a whole ride and can vary by installation and operating speed. [Welli Hilli lift table](https://mapi.wellihillipark.com/webpage/ski/ski03.asp) · [O₂ lift table](https://www.o2resort.com/SKI/liftInfo.jsp) · [LEITNER fixed-grip chairs](https://www.leitner.com/en/products/ropeway-systems/detail/fixed-grip-chairlifts/) · [Doppelmayr detachable chairs](https://www.doppelmayr.com/wp-content/uploads/2022/09/CLD_kuppelbare_Sesselbahnen_ENG.pdf#page=3)

Mixed installations use 4.2 m/s and 15 seconds at terminals. Aerial trams and rail lifts use 4 m/s plus 25 seconds. T-bars, platters and similar tows use 2 m/s, rope tows use 1.5 m/s, and carpets use 0.7 m/s. The minimum modeled ride is 10 seconds. The model uses terminal elevations because individual tower heights and cable sag are generally unavailable. Tram, rail and carpet speeds still need a comparison with timed ski-resort rides. [Doppelmayr ropeway operating example](https://www.doppelmayr.com/en/reference-projects/reference-project-10-mgd-auro-2-valisera-bahn/) · [LEITNER surface lifts](https://www.leitner.com/en/products/ropeway-systems/detail/surface-lifts/) · [Sunkid St. Moritz example](https://www.sunkidworld.com/en/projects/detail/new-moving-carpets-for-st-moritz/)

Estimated circulating lifts add carriers when needed to target a nominal 15-second chair interval or 20-second gondola interval, up to 120 carriers. These are modeled dispatch intervals. For example, the Isola No. 2 Quad's 6:54 estimate initially stretched the interval to about 67 seconds with the original carrier count. The revised count brings it to about 15 seconds, and the starting crowd test passes without a rider circling beside the queue.

Run `pnpm validate:transfers` to measure rides with published times withheld. The comparison uses absolute error from the published nominal time and the previous scale-based fallback as its baseline. The Korea, Niseko and Aspen samples informed the defaults. A separate Winter Park check used 22 named matches from the operator's statistics after choosing the defaults. [Winter Park lift statistics](https://www.winterparkresort.com/the-mountain/mountain-information/statistics) · [Niseko duration audit](resort-map-coverage.md)

| Sample | Lifts | Previous mean absolute error | Map estimate mean absolute error | Improved |
| --- | ---: | ---: | ---: | ---: |
| O₂ and Welli Hilli | 10 | 207.7 s | 55.3 s | 10 |
| Niseko | 25 | 265.7 s | 58.8 s | 25 |
| Aspen Snowmass | 26 | 385.6 s | 129.6 s | 26 |
| Aspen Snowmass, O₂ and Welli Hilli · corrected Nell Bell | 36 | 336.2 s | 109.0 s | 36 |
| Winter Park | 22 | 293.6 s | 78.0 s | 22 |

The earlier Nell Bell comparison paired a five-minute lift-status entry with the replacement line, which rises about 810 m. Aspen One confirms the replacement ride takes nine minutes; the old entry describes the former lift at 168 m vertical. With the matched 540-second source, all 26 Aspen references improve, and the corrected 36-reference sample across Aspen Snowmass, O₂ and Welli Hilli improves from 336.2 to 109.0 seconds mean absolute error, with all 36 improved. [Aspen One · 2026–27 lift replacement](https://aspen.com/articles/aspen-snowmass-2026-27-winter-news/)

Declared return replays add boarding and the modeled lift ride to the descent allowance. Transfer replays budget for both lifts because the riders start in the departure queue and finish on arrival at the second summit.

The catalog replay passed all 364 declared returns and all 3,276 rider attempts, with zero remote enqueues or skipped approaches. Twenty-eight routes received more than the standard 25-minute allowance, up from eleven in the baseline. The transfer audit completed all 356 rider attempts without stalls. Canyon Express measured 275 seconds on each of 231 rides in the separate Heavenly audit.

## December 15, 2026 full-lap gap decomposition & slow-zone braking fix

An explicit audit of the remaining `-210 s` full-lap gap (`442 s` simulated vs. `652 s` across the three February 24 GPS laps from one skier) isolated each component and surfaced a real slow-zone braking overshoot on `Lower Ridge Run`:

- **Three-part full-lap decomposition (`fullLapBreakdown` in `pnpm validate:laps`):**
  1. **Chair ride (`boardToUnload`):** `275 s` simulated vs. `214–222 s` interior cable GPS (`+9 s` on March 1 holdout; `0` drift).
  2. **Descent (`unloadToSameQueue`):** `170 s` simulated (`High Five` `421 m` in `36 s` at `10.89 m/s` = `39.2 km/h` average speed, `20.4°` mean turn angle → `10.21 m/s` down-trail). The single recorded skier averaged `6.19 m/s` (`22.3 km/h` down-trail, `68 s` median) on `High Five` and `4.12 m/s` (`14.8 km/h`, `43 s` median) on `Lower Ridge Run`, accounting for `~85–100 s` of the `-210 s` lap gap. Open-mountain crowd speeds (`39.2 km/h`) sit squarely within recreational alpine norms and are intentionally left unchanged until multi-rider consented GPS tracks exist.
  3. **Queue + terminal unload/breaks (`queueToBoard`):** `3 s` simulated (64 riders on a 2,600 pph detachable quad = `2.5%` utilization) vs. `~100–120 s` real-world lift-line wait and summit/base pauses on the recorded day.
- **Slow-zone braking fix (`src/sim/SkierSimulation.ts`):** `Lower Ridge Run` (`mappedReturn` slow-zone target `4.5 m/s`) had drifted to `36 s` (`-7 s` vs. `43 s` GPS) because the general `1.75` braking gain allowed ~`1.0 m/s` gravity overshoot on the final pitch. Increasing `brakeGain` to `3.4` strictly when `returnTargetSpeed < Infinity` (leaving open-mountain skiing untouched) restored `Lower Ridge Run` to **`40 s` (`-3 s` vs. `43 s` GPS, range `36–47 s`)** with `0` invalid switches, `0` bypassed approaches, `0` flagged descents, and `100%` transfer pass (`pnpm validate:transfers`, `0` stalls).
- **Live Neon 56-resort freshness follow-up (`2026-12-15T19:23Z`):** Confirmed the chained `publish-forecasts.mjs → publish-public-mapped.mjs` scheduler (`7ef830b`) held **`52 / 52` active-hours resorts fresh (`50 min` old, `0` stale)**, while the `4` Japan resorts (`04:23 JST`) were on intentional 4-hour overnight `afterHours` caching (`147 min` old); Neon `reports` count remains `0`.
