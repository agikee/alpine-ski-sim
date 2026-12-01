import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import coverage from '../config/mapped-resorts.json' with { type: 'json' };
import returns from '../config/mapped-returns.json' with { type: 'json' };
import { optionalJson } from './resort-import/files.mjs';

export const trackerFile = 'docs/pass-resort-tracker.md';
const marker = '<!-- generated coverage -->';
const compare = (a, b) => a.localeCompare(b, 'en');
const statuses = ['Playable', 'Mapped lap', 'Mapped descent', 'Linked ski area', 'Choose area', 'Playable areas', 'Terrain guide', 'Weather only', 'Missing', 'Review'];

function readRoster(source) {
  const [header, ...lines] = source.trimEnd().split(/\r?\n/);
  if (header !== 'pass\tkind\tcountry\tsubdivision\tid\tname\tparent') throw new Error('Unexpected pass roster columns');
  const keys = new Set();
  const rows = lines.map(line => {
    const fields = line.split('\t');
    const [pass, kind, country, subdivision, id, name, parent] = fields;
    const key = pass + '/' + id;
    if (fields.length !== 7 || fields.some(field => !field) || !['Epic', 'Ikon'].includes(pass)
        || !['Standard', 'Bonus', 'Area'].includes(kind) || (kind === 'Area') !== (parent !== '-')
        || !/^[a-z0-9-]+$/.test(id) || keys.has(key)) throw new Error('Invalid or duplicate pass roster row: ' + line);
    keys.add(key);
    return { pass, kind, country, subdivision, id, name, parent, areas: [] };
  });
  const destinations = rows.filter(row => row.kind !== 'Area');
  for (const area of rows.filter(row => row.kind === 'Area')) {
    const destination = destinations.find(row => row.pass === area.pass && row.id === area.parent);
    if (!destination) throw new Error('Unknown destination for ' + area.id);
    destination.areas.push(area);
  }
  return { rows, destinations };
}

function entryStatus(record, pass, id, records) {
  if (!record) return 'Missing';
  if (!record.catalog?.passes.includes(pass)) return 'Review';
  if (record.capability === 'playable') return 'Playable';
  if (record.capability === 'weather-only') {
    if (Object.hasOwn(coverage.groups,id) && coverage.groups[id].some(member => records[member])) return 'Choose area';
    if (coverage.unmapped[id]?.terrainGuide) return 'Terrain guide';
    if (Object.hasOwn(returns,id)) return 'Mapped lap';
    if (Object.hasOwn(coverage.areas,id)) return 'Mapped descent';
    if (Object.hasOwn(coverage.links,id) && records[coverage.links[id].resortId]?.profile) return 'Linked ski area';
  }
  return record.capability === 'weather-only' ? 'Weather only' : 'Review';
}

export function destinationStatus(row) {
  if (['Playable','Mapped lap','Mapped descent','Choose area','Linked ski area','Terrain guide'].includes(row.status)) return row.status;
  if (row.areas.some(area => area.status === 'Playable')) return 'Playable areas';
  if (row.status === 'Review' || row.areas.some(area => area.status === 'Review')) return 'Review';
  if (row.status === 'Weather only' || row.areas.some(area => area.status === 'Weather only')) return 'Weather only';
  return 'Missing';
}

function mapWork(row, report) {
  if (!report) return 'Check import evidence';
  const link = '../config/resorts/reports/' + row.id + '.json';
  const inv = report.operatorInventory;
  if (inv?.status !== 'ready' || !Array.isArray(inv.unmatched)) return '[Obtain operator inventory](' + link + ')';
  if (!inv.unmatched.length) return '[All recorded names matched](' + link + ')';
  const lifts = inv.unmatched.filter(item => item.kind === 'lift').length;
  const trails = inv.unmatched.filter(item => item.kind === 'run').length;
  return '[Review ' + lifts + ' lift / ' + trails + ' trail names](' + link + ')';
}

export async function renderPassTracker(root, records, updatedReports = new Map()) {
  const original = await readFile(join(root, trackerFile), 'utf8');
  const split = original.indexOf(marker);
  if (split < 0) throw new Error('Missing coverage marker in ' + trackerFile);
  const { rows, destinations } = readRoster(await readFile(join(root, 'config/pass-resorts.tsv'), 'utf8'));
  const out = [original.slice(0, split) + marker, '', '## Coverage by pass', ''];
  for (const row of rows) row.status = entryStatus(records[row.id], row.pass, row.id, records);
  for (const row of destinations) row.coverage = destinationStatus(row);
  const columns = statuses.filter(status => destinations.some(row => row.coverage === status));
  out.push('| Pass | Destinations | ' + columns.join(' | ') + ' |', '| --- | ---: | ' + columns.map(() => '---:').join(' | ') + ' |');
  const sections = [
    ['Epic', destinations.filter(row => row.pass === 'Epic' && row.kind === 'Standard')],
    ['Ikon', destinations.filter(row => row.pass === 'Ikon' && row.kind === 'Standard')],
    ['Ikon Bonus Mountains', destinations.filter(row => row.pass === 'Ikon' && row.kind === 'Bonus')],
  ];
  for (const [title, subset] of [...sections, ['Total', destinations]]) {
    const counts = columns.map(status => subset.filter(row => row.coverage === status).length);
    out.push('| ' + [title, subset.length, ...counts].join(' | ') + ' |');
  }
  out.push('', '## Playable resort map audits', '',
    '| Pass | Resort | Unmatched names in the latest operator inventory |', '| --- | --- | --- |');
  for (const row of rows.filter(row => row.status === 'Playable').sort((a, b) => compare(a.pass, b.pass) || compare(a.name, b.name))) {
    const report = updatedReports.get(row.id) ?? await optionalJson(join(root, 'config/resorts/reports', row.id + '.json'));
    out.push('| ' + [row.pass, row.name, mapWork(row, report)].join(' | ') + ' |');
  }
  out.push('', '## Mapped slopes and rider checks', '',
    'Each entry opens in the shared simulator. The route shown is the featured descent. The map contains additional surveyed features. The rider check follows the descent and reboards the lift with one and eight simulated riders.', '',
    '| Resort or ski area | Featured descent | Rider check |', '| --- | --- | --- |');
  for (const id of Object.keys(coverage.areas).filter(id => records[id]).sort((a,b) => compare(records[a].catalog.name,records[b].catalog.name))) {
    const network = await optionalJson(join(root,'public/resort-networks',id + '.json'));
    out.push('| ' + [records[id].catalog.name, network?.areas?.[0]?.name?.replaceAll('|','／') ?? 'Awaiting map', returns[id] ? 'Passed' : 'Descent only'].join(' | ') + ' |');
  }
  for (const [title, subset] of sections) {
    out.push('', '## ' + title, '', '| Country | State or province | Destination | Local status |', '| --- | --- | --- | --- |');
    for (const row of subset.sort((a, b) => compare(a.country, b.country) || compare(a.subdivision, b.subdivision) || compare(a.name, b.name))) {
      out.push('| ' + [row.country, row.subdivision === '-' ? '—' : row.subdivision, row.name, row.coverage].join(' | ') + ' |');
    }
  }
  out.push('', '## Ski areas within a destination', '',
    'Each status below applies to an individual directory entry. Combined destinations open a choice of member areas. Areas listed here are excluded from the totals above. [Epic partners](https://www.epicpass.com/regions/partner-resorts.aspx) · [Ikon shared areas](https://www.ikonpass.com/en/compare-passes) · [Chamonix](https://www.ikonpass.com/en/destinations/chamonix-mont-blanc-valley) · [St. Moritz](https://www.ikonpass.com/en/faq) · [Andorra](https://www.grandvalira.com/en/ski-pass/ikon-pass)',
    '', '| Pass | Destination | Area entry status | Ski areas |', '| --- | --- | --- | --- |');
  for (const row of destinations.filter(row => row.areas.length).sort((a, b) => compare(a.pass, b.pass) || compare(a.name, b.name))) {
    for (const status of statuses) {
      const members = row.areas.filter(area => area.status === status).map(area => area.name).sort(compare);
      if (members.length) out.push('| ' + [row.pass, row.name, status, members.join(', ')].join(' | ') + ' |');
    }
  }
  const listed = new Set(rows.map(row => row.pass + '/' + row.id));
  const unreviewed = [];
  for (const [id, { catalog }] of Object.entries(records)) {
    for (const pass of catalog?.passes ?? []) {
      if (['Epic', 'Ikon'].includes(pass) && !listed.has(pass + '/' + id)) unreviewed.push(pass + ' · ' + catalog.name + ' (`' + id + '`)');
    }
  }
  if (unreviewed.length) out.push('', '## Catalog entries awaiting a pass membership check', '',
    'Check these entries against the season terms before adding them to the totals.', '', ...unreviewed.sort(compare).map(label => '- ' + label));
  return out.join('\n') + '\n';
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const records = await optionalJson(join(root, 'src/sim/resorts/generated/imported-resorts.json'));
  const output = await renderPassTracker(root, records);
  const file = join(root, trackerFile);
  if (process.argv.includes('--check')) {
    if (output !== await readFile(file, 'utf8')) throw new Error('Pass tracker is stale. Run pnpm resort:tracker.');
  } else {
    await writeFile(file, output);
  }
}
