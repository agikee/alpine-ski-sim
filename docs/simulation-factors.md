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
