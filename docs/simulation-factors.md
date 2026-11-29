# Simulation engine factors

The following inventory tracks the inputs and rules used by the snow engine, rider simulator, lift simulator and day planner. Update it when an input or behavior changes.

| Area | Current factors | Implementation |
| --- | --- | --- |
| Weather and time | Resort-local date and hour, scenario or live forecast, base and summit points, air temperature and elevation lapse rate, relative humidity, wet-bulb temperature, rain and snowfall, cloud and visibility, freezing level, shortwave radiation, wind speed, gusts and direction. An eligible station reading can anchor opening depth. | [Weather ingestion](../src/sim/liveResortFeed.ts) |
| Terrain | Elevation, pitch, aspect, downhill direction, terrain shade, sky exposure, tree shelter, ridge exposure, trail geometry, width and difficulty, lift access and directed transfers. Older authored sectors include modeled approaches. | [Terrain compilation](../src/sim/ResortSectorTerrain.ts) · [Atlas sectors](../src/sim/resorts/networkSector.ts) |
| Snow and grooming | Opening depth and fresh snow, prior precipitation and cooling, density, settling, meltwater, freezing and thawing, wind scour and drifting, sunlight, traffic wear, compaction, grooming overrides and groomer passes. Surface estimates include powder, corduroy, packed chalk, corn, slush, crust, ice and moguls. | [Snow physics](../src/sim/MountainConditionsEngine.ts) · [Local rider wear](../src/sim/SnowField.ts) |
| Rider decisions | Population and skill mix, rider archetype, skis or snowboard, stance, fatigue, confidence, patience, group and lesson behavior, difficulty, snow surface, grooming, shelter, traffic, and lift access. | [Rider simulation](../src/sim/SkierSimulation.ts) |
| Movement and contacts | Gravity, slope and terrain, edge grip, drag, braking, turn cadence, lateral steering, wind exposure, bumps, line of sight, time to collision, nearby riders, trees, signs, nets, and station footprints. | [Rider simulation](../src/sim/SkierSimulation.ts) · [Contacts](../src/sim/SlopeContacts.ts) |
| Lift operations | Lift geometry, nominal travel time, haul speed, chair seats and interval, group and singles queues, boarding and unloading, wind and patrol holds, alternative lifts, and operator status where supported. | [Lift simulation](../src/sim/ChairliftSystem.ts) · [Published ride times](../src/sim/liftTiming.ts) |
| Recommendations | Rider profile, difficulty limit, connected runs, forecast cover and surface by hour, wind and patrol holds, confirmed closures and dated lift hours. Estimated run speed, chair time, traverse time and sampled simulation waits determine time skiing. Map and resort ratings also use grip, bump comfort, exposure and modeled traffic. | [Day plan](../src/sim/dayPlan.ts) · [Ratings and comparison](../src/sim/MountainConditionsEngine.ts) |

The five Lab controls that apply directly to the simulation are playback speed, snow wear rate, rider recklessness, powder preference and lift haul speed. [Simulation control types](../src/sim/types.ts)

The [conditions audit](conditions-validation.md), [lap timing audit](lap-timing.md), and [map and transfer audit](resort-map-coverage.md) document evidence and limits for specific outcomes. Inputs such as rider preference, unsourced queues and modeled grooming remain estimates.

## Twenty simulation improvements verified November 27, 2026

The shared changes run in the local simulator and publisher. The elevation-weather experiments run through the historical replay command. All 19 playable resorts passed a live dual-elevation weather check with nine hourly forecasts each. Five California resorts have independent archived station observations for the five-winter replay. The last winter supplied the held-out observations used below.

| # | Change | Where it applies |
|---:|---|---|
| 1 | Join base and summit series by local timestamp. Flag missing and ambiguous ski hours. | Weather ingestion |
| 2 | Use hourly measurements when the summit’s current timestamp disagrees with the base. A missing current hour prevents a complete edition. | Weather ingestion |
| 3 | Check 24 consecutive hours of weather before initializing opening wetness and crust. Use the resort clock across daylight-saving changes. | Weather ingestion |
| 4 | Include precipitation ending at the current hour in the trailing 24-hour snowfall total. | Weather ingestion |
| 5 | Require a snow station’s elevation to fall within the modeled mountain before applying its depth adjustment. | Opening depth |
| 6 | Advance surface physics for elapsed fractions of a quarter hour while retaining exact whole-step checkpoints for rewinds. Ignore zero and invalid rider time steps and honor positive sub-millisecond steps. | Snow and rider clocks |
| 7 | Initialize fresh cover and grooming texture from the separate base and summit snowfall histories. | Private physics trial |
| 8 | Keep a shallower summit snowpack when the weather provider reports more depth at the base. | Private physics trial |
| 9 | Apply reported hourly snowfall at each elevation, preserving the reported amount without a second phase or terrain uplift adjustment. | Private physics trial |
| 10 | Apply reported rain separately at each elevation. A dry base can stay dry during summit snowfall. | Private physics trial |
| 11 | Assign precipitation to its hour-ending interval so a short storm contributes to the correct part of the ski day. | Private physics trial |
| 12 | Use supplied base and summit wet-bulb temperatures when available. Distinguish missing shortwave radiation from measured zero when estimating solar heating. | Private physics trial |
| 13 | Detect riders crossing an entire rotated lift platform between ticks. Use its real footprint and a spatial index to skip distant stations. | Rider contacts |
| 14 | Reuse each rider archetype’s ordered trail choices. Binary-search long trail polylines for rider progress while preserving the original tie rule. | Rider routing |
| 15 | Keep turn force at full precision during movement and round aggregate telemetry where displayed. | Rider physics |
| 16 | Reuse time-zone formatters and cache solar terms by local date and time zone with a fixed capacity. | All resort clocks and daylight |
| 17 | Cache intermediate snow states on demand when scrubbing. Repeated seeks can resume from the nearest saved hour. The intermediate cache uses at most 2.5 MiB extra per engine. | Timeline |
| 18 | Initialize a live forecast directly, reuse exact-hour weather slots, and omit the unused closing display calculation when another hour is selected. | Forecast computation |
| 19 | Save exact hourly base and upper-piste depth summaries. Station validation reuses them and reconstructs older editions on demand. | Publisher and station validation |
| 20 | Compare candidates on identical held-out observations and baselines, recording per-date wins, regressions, mean absolute errors and the 90th percentile. Keep trial editions out of public forecasts and model-training capture. | Accuracy evaluation |

### Measured results

Across 5,985 matched depth observations from December 1, 2025 through April 30, 2026, the current engine averaged 1.894 cm absolute error and the elevation-weather candidate averaged 1.910 cm. For the 5,887 hours with a morning station benchmark, the current engine averaged 1.681 cm, the candidate 1.698 cm and carrying the morning reading forward 1.945 cm. The candidate improved Heavenly slightly and regressed at four resorts. The default model reproduced all 17,895 pre-change station predictions across depth, change in depth, and air temperature. These archived replays use historical weather reanalysis. Firsthand observations remain necessary to measure trail-surface accuracy. [Per-resort errors and matched counts](../ops/snow-accuracy/simulation-quality-holdout-2026-11-27.json) · [Weather variable definitions](https://open-meteo.com/en/docs)

| Local CPU workload | Resorts | Before | After |
|---|---:|---:|---:|
| Eight time scrubs, including backward seeks | 19 | 10.89 ms | 7.12 ms |
| Sixty simulation ticks with 64 riders | 19 | 10.60 ms | 10.16 ms |
| Ten thousand rider trail choices | 19 | 1.43 ms | 0.09 ms |
| Extract one station day from an already computed hourly forecast | 18 eligible | 11.75 ms | 0.004 ms |

Each number is the median across resorts of five timed samples after warmup. The rider measurement excludes browser rendering. Corrected station contacts changed the rider-position checksum at Keystone and Vail. All 36 riders returned to the intended lift across four mapped routes in the separate lap check. The weather-scrubbing, station-score and route-choice checksums matched at every eligible resort. Zao Onsen had no eligible scoring station. [Per-resort timings and live coverage](../ops/snow-accuracy/simulation-quality-performance-2026-11-27.json)

Run a dated dataset through both forms of the validator with the same `--split holdout` and `--output` options. Enable the experiment with `--elevation-weather`. Compare the two saved reports with `node scripts/compare-simulation-quality.mjs control.json.gz trial.json.gz`. Run `node scripts/benchmark-simulation.mjs` for the CPU workloads. The optional `--editions DIRECTORY` adds station scoring using a saved `<resort-id>.json` edition for each eligible resort.
