import { describe, expect, it } from 'vitest';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { configuredDepthStation, parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { fetchRegionalDepthReading, openingDepthStation } from '../server/station-observations.mjs';
import { inferLiftSeats, liftTiming } from '../src/sim/liftTiming.ts';
import { mappedWeatherHandler } from '../server/public-mapped-forecasts.mjs';

describe('Opus 5.6 P2 — Japan JMA Depth Anchor, Lift Seats, Ride-Yourself Physics, Singles & CDN Guard', () => {
  it('promotes verified JMA AMeDAS opening depth anchoring for Niseko, Furano, and Rusutsu', async () => {
    const niseko = getResortProfile('niseko-jp');
    const furano = getResortProfile('furano-jp');
    const rusutsu = getResortProfile('rusutsu-jp');
    expect(configuredDepthStation(niseko)).toMatchObject({ provider: 'JMA', id: '16286', elevationM: 264 });
    expect(configuredDepthStation(furano)).toMatchObject({ provider: 'JMA', id: '12691', elevationM: 350 });
    expect(configuredDepthStation(rusutsu)).toMatchObject({ provider: 'JMA', id: '16281', elevationM: 440 });
    expect(openingDepthStation(niseko)).toMatchObject({ provider: 'JMA', id: '16286', depth: true });

    const times = Array.from({ length: 24 }, (_, h) => `2026-12-28T${String(h).padStart(2, '0')}:00`);
    const block = {
      utc_offset_seconds: 32400,
      current: { time: '2026-12-28T07:30', temperature_2m: -6, snow_depth: 0.40 },
      hourly: {
        time: times,
        temperature_2m: times.map(() => -6),
        relative_humidity_2m: times.map(() => 75),
        cloud_cover: times.map(() => 50),
        snowfall: times.map(() => 0),
        rain: times.map(() => 0),
        wind_speed_10m: times.map(() => 12),
        wind_gusts_10m: times.map(() => 18),
        wind_direction_10m: times.map(() => 290),
        visibility: times.map(() => 12000),
        snow_depth: times.map(() => 0.40),
        freezing_level_height: times.map(() => 200),
      },
    };
    // 2026-12-28 07:00 JST -> 2026-12-27T22:00:00Z, reading 118 cm
    const mockReq = async (url) => {
      if (String(url).includes('/16286/20261228_06.json')) {
        return new Response(JSON.stringify({
          '20261228070000': { prefNumber: 16, observationNumber: 286, snow: [118, 0] },
        }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const reading = await fetchRegionalDepthReading(niseko, block, mockReq, Date.parse('2026-12-28T00:00:00Z'));
    expect(reading).toMatchObject({ triplet: '16286', stationName: 'Kimobetsu', snowDepthCm: 118 });

    const feed = parseOpenMeteoResortPayload(niseko, [block, block], reading);
    expect(feed.openingSnowpack?.source).toMatchObject({ kind: 'station', name: 'Kimobetsu' });
    expect(feed.openingSnowpack?.baseDepthCm).toBeGreaterThan(110);
  });

  it('infers chairlift seat capacity from lift type and name rather than defaulting all mapped lifts to 6', () => {
    expect(inferLiftSeats('Ace Gondola', 'gondola')).toBe(8);
    expect(inferLiftSeats('Peak Tram', 'cable_car')).toBe(12);
    expect(inferLiftSeats('Lakeview Triple', 'chair_lift')).toBe(3);
    expect(inferLiftSeats('King Holiday Pair #1', 'chair_lift')).toBe(2);
    expect(inferLiftSeats('Summit Quad', 'chair_lift')).toBe(4);
    expect(inferLiftSeats('Express 6-Pack', 'chair_lift')).toBe(6);
    expect(inferLiftSeats('Unnamed Chair', 'chair_lift')).toBe(4);
    expect(inferLiftSeats('Surface Platter', 'platter')).toBe(1);
    expect(inferLiftSeats('Upper T-Bar', 't-bar')).toBe(2);
    expect(liftTiming('niseko-jp', 'Ace Gondola', undefined, { cableMeters: 1600, type: 'gondola' })?.seats).toBe(8);
    expect(liftTiming('ikon-szm', 'Lakeview Triple', undefined, { cableMeters: 900, type: 'chair_lift' })?.seats).toBe(3);
  });

  it('lets a braking player stop cleanly at 0 km/h and prevents uphill gliding while keeping Singles unmeasured until sampled', async () => {
    const resort = getResortProfile('heavenly-tahoe');
    const sector = new ResortSectorTerrain(await loadBakedSectorSpec('heavenly-tahoe'));
    const sim = new SkierSimulation({ resort, sector });
    // Before 3 on & 3 off wait samples exist, singlesDeltaMeasured must be false (no fake +12%/+28%).
    expect(sim.getTelemetry().singlesDeltaMeasured).toBe(false);

    sim.startPlayerRide(0);
    const player = sim.agents[sim.playerAgentId];
    expect(player).toBeDefined();
    player.speed = 6;
    sim.setPlayerInput({ brake: true, tuck: false, left: false, right: false, jump: false });
    for (let i = 0; i < 180; i++) sim.stepFixed(1 / 30);
    expect(player.speed).toBeLessThan(0.15);

    // Point strictly uphill and release brake: speed must stay at 0 (no uphill gliding).
    const pt = sector.samplePointAtProgress(0, 0.45);
    player.x = pt.x;
    player.z = pt.z;
    player.y = sim.getElevationAt(pt.x, pt.z);
    player.yaw = Math.atan2(-pt.tangentX, -pt.tangentZ);
    player.speed = 1.5;
    sim.setPlayerInput({ brake: false, tuck: false, left: false, right: false, jump: false });
    for (let i = 0; i < 90; i++) sim.stepFixed(1 / 30);
    expect(player.speed).toBeLessThan(0.15);
  });

  it('redirects unexpected query strings on /forecasts/* to the canonical path to protect CDN caching', async () => {
    let status = 0;
    let headers = {};
    const res = {
      writeHead(code, hdrs) { status = code; headers = hdrs; },
      end() {},
    };
    let readCalls = 0;
    await mappedWeatherHandler(
      { method: 'GET', url: '/forecasts/epic-vail-co/latest.json?cachebust=12345' },
      res,
      async () => { readCalls++; return { revision: 'a'.repeat(24), bytes: Buffer.from('{}') }; },
    );
    expect(status).toBe(308);
    expect(headers.Location).toBe('/forecasts/epic-vail-co/latest.json');
    expect(readCalls).toBe(0);

    // Canonical path with no extra query params serves 200 cleanly.
    await mappedWeatherHandler(
      { method: 'GET', url: '/forecasts/epic-vail-co/latest.json' },
      res,
      async () => { readCalls++; return { revision: 'a'.repeat(24), bytes: Buffer.from('{}') }; },
    );
    expect(status).toBe(200);
    expect(readCalls).toBe(1);
  });
});
