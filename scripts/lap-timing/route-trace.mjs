// Observe the first downhill journey only. Subsequent rides by faster agents
// still affect the simulation, but cannot overwrite the recorded outcome.
export function observeRoute(riders, sim, sector) {
  const scale = sector.spec.worldUnitsPerMeter;
  const crossings = sector.compiledTrails.map((_, trail) => sector.junctions.filter(j => j.branches.some(b => b.trailIdx === trail)));
  const states = sim.agents.map(() => ({ events: [], visits: [], lastTrail: undefined, tracked: false, stalled: false }));
  function point(agent) {
    return [Math.round(agent.x / scale), Math.round(agent.z / scale)];
  }
  function event(s, agent, type, value) {
    s.events.push({ sec: Math.round(sim.simTime - s.unloaded), type, ...(value !== undefined && { value }), xyM: point(agent) });
  }
  return {
    tick(agent, tick) {
      const s = states[agent.id], rider = riders[agent.id];
      if (s.done || rider.unloadedAt === null) return;
      if (!s.tracked) {
        s.tracked = true;
        s.unloaded = sim.simTime;
        s.lastMoved = sim.simTime;
        s.x = agent.x;
        s.z = agent.z;
      }
      if (agent.state === 'skiing' && agent.assignedTrailIdx !== s.lastTrail) {
        const trail = agent.assignedTrailIdx;
        event(s, agent, s.lastTrail === undefined ? 'unload-to-trail' : 'junction', sector.spec.trails[trail].id);
        if (s.lastTrail !== undefined) s.events.at(-1).junctionId = agent.lastJunctionId;
        s.visits.push({ trail: sector.spec.trails[trail].id, near: {} });
        s.lastTrail = trail;
      }
      // Record the closest sampled pass to each fork on this visit. This
      // locates a missed switch even when the rider never enters its radius.
      if (tick % 6 === 0 && agent.state === 'skiing' && s.lastTrail !== undefined) {
        const visit = s.visits.at(-1);
        for (const node of crossings[s.lastTrail]) {
          const distance = Math.hypot(agent.x - node.worldX, agent.z - node.worldZ) / scale;
          if (distance <= 35 && (!visit.near[node.id] || distance < visit.near[node.id].distanceM)) {
            visit.near[node.id] = { distanceM: Math.round(distance * 100) / 100,
              sec: Math.round(sim.simTime - s.unloaded), xyM: point(agent) };
          }
        }
      }
      if (agent.inBaseApproach && s.approach !== agent.approachLiftIdx) {
        event(s, agent, 'approach', agent.approachLiftIdx);
      }
      if (agent.state === 'queued') {
        event(s, agent, 'queue', agent.assignedLiftIdx);
        s.done = true;
      } else if (agent.state === 'route_complete') {
        event(s, agent, 'trail-ended');
        s.done = true;
      } else if (tick % 30 === 0) {
        if (Math.hypot(agent.x - s.x, agent.z - s.z) > 15 * scale) {
          s.x = agent.x; s.z = agent.z; s.lastMoved = sim.simTime;
        } else if (!s.stalled && sim.simTime - s.lastMoved >= 120) {
          s.stalled = true;
          event(s, agent, 'stall', agent.pendingTrailEntry !== undefined ? 'unload-access' : agent.inBaseApproach ? 'queue-approach' : agent.state);
        }
      }
      s.approach = agent.inBaseApproach ? agent.approachLiftIdx : undefined;
    },
    results() {
      return {
        alternateLiftArrivals: riders.filter(r => r.returnLift !== null && r.returnLift !== 0).length,
        endedWithoutLift: states.filter(s => s.events.at(-1)?.type === 'trail-ended').length,
        stalledRiders: states.filter(s => s.stalled).length,
        traces: states.map((s, id) => ({ id, events: s.events, visits: s.visits })),
      };
    },
  };
}
