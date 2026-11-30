import { BODY_RADIUS } from '../../src/sim/SlopeContacts.ts';

// Observe the first downhill journey only. Subsequent rides by faster agents
// still affect the simulation, but cannot overwrite the recorded outcome.
export function observeRoute(riders, sim, sector) {
  const scale = sector.spec.worldUnitsPerMeter;
  const crossings = sector.compiledTrails.map((_, trail) => sector.junctions.filter(j => j.branches.some(b => b.trailIdx === trail)));
  const states = sim.agents.map(() => ({ events: [], visits: [], lastTrail: undefined, tracked: false, stalled: false }));
  const terminals = [sim.lift, ...sim.secondaryLifts].flatMap(lift => lift.terminals);
  const bodyScale = sector.spec.mappedTransfer ? scale : 1;
  const overlaps = new Map();
  let sustainedOverlaps = 0;
  let stationPenetrations = 0;
  function point(agent) {
    return [Math.round(agent.x / scale), Math.round(agent.z / scale)];
  }
  function event(s, agent, type, value) {
    s.events.push({ sec: Math.round(sim.simTime - s.unloaded), type, ...(value !== undefined && { value }), xyM: point(agent) });
  }
  return {
    sampleContacts() {
      const skiing = sim.agents.filter(a => a.state === 'skiing' && !states[a.id].done);
      const active = new Set();
      for (const [index, a] of skiing.entries()) {
        const state = states[a.id];
        const inside = terminals.some(t => a.y <= t.top && t.contains(a, -0.01));
        if (inside && !state.inside) stationPenetrations++;
        state.inside = inside;
        for (const b of skiing.slice(index + 1)) {
          const diameter = BODY_RADIUS * bodyScale *
            ((a.archetype === 'snake_kid' ? 0.78 : 1) + (b.archetype === 'snake_kid' ? 0.78 : 1));
          if (Math.abs(a.y - b.y) > diameter || Math.hypot(a.x - b.x, a.z - b.z) >= 0.95 * diameter) continue;
          const key = a.id * riders.length + b.id;
          active.add(key);
          const samples = (overlaps.get(key) ?? 0) + 1;
          overlaps.set(key, samples);
          if (samples === 3) sustainedOverlaps++; // First through third half-second sample spans one second.
        }
      }
      for (const key of overlaps.keys()) if (!active.has(key)) overlaps.delete(key);
      for (const a of sim.agents) if (a.state !== 'skiing') states[a.id].inside = false;
    },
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
        stationPenetrations, sustainedOverlaps,
        alternateLiftArrivals: riders.filter(r => r.returnLift !== null && r.returnLift !== 0).length,
        endedWithoutLift: states.filter(s => s.events.at(-1)?.type === 'trail-ended').length,
        stalledRiders: states.filter(s => s.stalled).length,
        traces: states.map((s, id) => ({ id, events: s.events, visits: s.visits })),
      };
    },
  };
}
