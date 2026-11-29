import { areaDescent, canModel, STATION_ACCESS_LIMIT_M } from '../../src/sim/resorts/networkSector.ts';

export function terminalGaps(lift, run, terrain) {
  function ends(feature) {
    const points = feature.paths[0];
    const first = points[0], last = points.at(-1);
    return terrain.height(...first) >= terrain.height(...last) ? [first, last] : [last, first];
  }
  const stations = ends(lift);
  return ends(run).map((point, i) => {
    const station = stations[i];
    return { horizontal: Math.hypot(point[0] - station[0], point[1] - station[1]),
      vertical: Math.abs(terrain.height(...point) - terrain.height(...station)) };
  });
}

export function returnGeometry(network, terrain) {
  const areas = (network.areas ?? []).map(area => {
    const row = { name: area.name, liftId: area.liftId, runId: area.runId, declared: area.returnToLift === true };
    try {
      const lift = network.features.find(feature => feature.id === area.liftId && feature.kind === 'lift' && canModel(feature));
      if (!lift) throw Error('Missing mapped lift.');
      const run = areaDescent(network, area);
      const path = run.paths[0];
      if (area.descent && terrain.height(...path[0]) <= terrain.height(...path.at(-1)))
        throw Error('Named descent must travel downhill.');
      const gaps = terminalGaps(lift, run, terrain);
      const issues = gaps.flatMap((gap, i) =>
        gap.horizontal > STATION_ACCESS_LIMIT_M.horizontal || gap.vertical > STATION_ACCESS_LIMIT_M.vertical
          ? [i === 0 ? 'unreachable-unload' : 'unreachable-base'] : []);
      return { ...row, gaps, issues };
    } catch (error) {
      return { ...row, issues: [error.message] };
    }
  });
  const declared = areas.filter(a => a.declared);
  return { status: !declared.length ? 'untested' : declared.some(a => a.issues.length) ? 'invalid' : 'geometry-checked', areas };
}

export function checkDeclaredGeometry(id, report) {
  const invalid = report.areas.filter(a => a.declared && a.issues.length);
  if (invalid.length) throw Error(id + ': ' + invalid.map(a => a.name + ' — ' + a.issues.join(', ')).join(' / '));
}
