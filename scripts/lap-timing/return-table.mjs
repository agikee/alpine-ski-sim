import { writeFile } from 'node:fs/promises';

export async function writeReturnTable(path, reports) {
  const rows = [['Resort ID', 'Lift area', 'Result', 'Unload gap m', 'Boarding gap m', 'Test riders',
    'Returned', 'Passed checkpoints', 'Remote enqueues', 'Skipped approaches', 'Elapsed seconds']];
  for (const report of [...reports].sort((a,b) => a.id.localeCompare(b.id))) {
    for (const area of report.geometry.areas) {
      const lap = report.areas.find(a => a.area === area.name);
      const status = lap ? lap.passed ? 'Replayed' : 'Replay failed' : 'No declared return';
      const head = [report.id, area.name, status, ...(area.gaps ?? [{},{}]).map(g => g.horizontal?.toFixed(1))];
      if (!lap?.cohorts?.length) rows.push([...head, '', '', '', '', '', '']);
      for (const group of lap?.cohorts ?? []) {
        rows.push([...head, group.attempted, group.returned, group.passedTrailCheckpoints,
          group.remoteEnqueues, group.skippedApproaches, group.elapsedSec]);
      }
    }
  }
  await writeFile(path, rows.map(row => row.map(x => '"' + String(x ?? '').replaceAll('"','""') + '"').join(',')).join('\n') + '\n');
}
