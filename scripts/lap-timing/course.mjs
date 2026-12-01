import { SkierSimulation } from '../../src/sim/SkierSimulation.ts';
import { ResortSectorTerrain } from '../../src/sim/ResortSectorTerrain.ts';
import { buildNetworkSector, measureCourse } from '../../src/sim/resorts/networkSector.ts';

// A one-way descent starts on snow. Boarding a lift never counts as finishing it.
export function reviewCourse(network, terrain, course, resort, counts) {
  const { sections, meters, namedMeters, gaps } = measureCourse(network, terrain, course);
  const run = network.features.find(f => f.id === course.runId);
  const sector = new ResortSectorTerrain(buildNetworkSector(network, terrain, run, resort));
  const cohorts = counts.map(count => {
    const sim = new SkierSimulation();
    sim.setSkierCount(count);
    sim.setScenario('bluebird_corn');
    sim.setResortWithSector(resort, sector, true);
    sim.restartTransfer();
    const checkpoints = Array(count).fill(0);
    const scale = sector.spec.worldUnitsPerMeter;
    const line = sector.compiledTrails[0];
    const end = line.spec.points.at(-1);
    const offCourse = new Set();
    const nearest = (agent, point) => Math.hypot(agent.x-point.x, agent.z-point.z)/scale;
    const startGap = Math.max(...sim.agents.map(a => nearest(a, line.spec.points[0])));
    const limit = 30 * Math.ceil(240 + meters/2);
    let step = 0;
    while (step++ < limit && sim.agents.some(a => a.state !== 'route_complete')) {
      sim.step(1/30);
      if (step % 6) continue;
      for (const a of sim.agents) {
        if (a.state === 'queued' || a.state === 'riding_lift' || a.assignedTrailIdx !== 0) offCourse.add(a.id);
        const guide = sector.sampleTrailGuidance(0, a.x, a.z, 0);
        const goal = (checkpoints[a.id] + 1) / 10;
        if (goal < 1 && Math.abs(guide.progress01-goal) <= 0.012 && guide.distFromCenter <= guide.halfWidth)
          checkpoints[a.id]++;
      }
    }
    const finished = sim.agents.filter(a => a.state === 'route_complete' && nearest(a,end) <= 20).length;
    const passedCheckpoints = checkpoints.filter(n => n === 9).length;
    return { riders: count, finished, passedCheckpoints, maxStartGapM: Math.round(startGap),
      maxFinishGapM: Math.round(Math.max(...sim.agents.map(a => nearest(a,end)))),
      ...(finished < count && { unfinished: sim.agents.filter(a => a.state !== 'route_complete' || nearest(a,end) > 20)
        .slice(0, 3).map(a => ({ state: a.state, checkpoints: checkpoints[a.id],
          progress: sector.sampleTrailGuidance(0, a.x, a.z, 0).progress01, speed: a.speed,
          x: a.x, z: a.z, inBaseApproach: a.inBaseApproach })) }),
      passed: startGap <= 20 && finished === count && passedCheckpoints === count && !offCourse.size };
  });
  return { name: course.name, finish: course.finish, limit: course.limit, meters, namedMeters, publishedMeters: course.publishedMeters,
    source: course.source, sections, gaps, cohorts, passed: cohorts.every(c => c.passed) };
}
