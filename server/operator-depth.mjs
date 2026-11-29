import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import imported from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };
import { resortInstant } from './morning-depth.mjs';
import { failureLabel, shiftDate, wallTime } from './opening-journal.mjs';

const zaoSource = 'https://zaomountainresort.com/ski/';
const rusutsuSource = 'https://rusutsu.com/en/snow-and-weather-report/';
const sources = {
  'zao-onsen-jp': { source: zaoSource, url: zaoSource, parse: zaoRows,
    areas: { yokokuraoomori: 'Yokokura / Omori', uwanodai: 'Uwanodai', utopia: 'Utopia',
      chuo: 'Chuo', paradise: 'Paradise', juhyosancho: 'Juhyo / Summit' } },
  'rusutsu-jp': { source: rusutsuSource, url: 'https://rusutsu.com/assets/partial/ajax/weather-report/get-front.php',
    parse: rusutsuRows, areas: { west: 'West Mountain', east: 'East Mountain', isola: 'Mt. Isola' } },
};

for (const [id, { operations }] of Object.entries(imported)) {
  if (operations?.provider !== 'aspen') continue;
  const liftUrl = new URL(operations.url);
  const url = new URL('/AspenSnowmass/SnowReport/Feed', liftUrl);
  url.searchParams.set('mountain', liftUrl.searchParams.get('mountain'));
  sources[id] = { source: operations.statusPageUrl, url: url.href, parse: aspenRows,
    areas: { base: 'Operator-reported base depth' } };
}

function depth(value) {
  if (!['number','string'].includes(typeof value) || !/^\d+(?:\.\d+)?$/.test(String(value).trim())) return null;
  const n = Number(value);
  return n < 1500 ? n : null;
}

function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0,10) === date;
}

function zaoRows(html, areas) {
  const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map(match => match[1])
    .filter(t => ['エリア名','積雪量','更新日時'].every(title => t.includes('>' + title + '</th>')));
  if (tables.length !== 1) throw new Error('Missing or ambiguous Zao area table');
  const rows = [];
  for (const [,tr] of tables[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const area = tr.match(/href=["'](?:https:\/\/zaomountainresort\.com)?\/area\/area-([a-z]+)\/["']/i)?.[1];
    if (!Object.hasOwn(areas, area)) continue;
    const cell = title => [...tr.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)]
      .filter(([,attrs]) => attrs.includes('data-title="' + title + '"')).map(([, ,v]) => v.replace(/<[^>]+>/g,'').trim());
    const dates = cell('更新日時'), depths = cell('積雪量');
    if (dates.length !== 1 || depths.length !== 1) throw new Error('Missing or ambiguous Zao area columns');
    const match = /^(\d{4}\/\d{2}\/\d{2}) ([01]\d|2[0-3]):([0-5]\d)$/.exec(dates[0]);
    const date = match?.[1].replaceAll('/','-');
    const stamp = validDate(date) ? new Date(date + 'T' + match[2] + ':' + match[3] + ':00+09:00').toISOString() : null;
    rows.push({ area, date, sourceUpdatedAt: stamp, depthCm: depth(depths[0].match(/^(\d+(?:\.\d+)?)\s*cm$/)?.[1]) });
  }
  if (!rows.length) throw new Error('Unrecognized Zao areas');
  return rows;
}

function rusutsuRows(body, areas) {
  const data = JSON.parse(body);
  return Object.keys(areas).flatMap(area => {
    const records = data[area]?.first;
    if (!Array.isArray(records)) throw new Error('Unrecognized Rusutsu area report');
    return records.map(r => {
      if (!r || !Object.hasOwn(r,'d') || !Object.hasOwn(r,'s')) throw new Error('Unrecognized Rusutsu depth fields');
      return { area, date: r.d, sourceUpdatedAt: null, depthCm: depth(r.s) };
    });
  });
}

const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function aspenRows(body) {
  const report = JSON.parse(body);
  const parts = /^(0?[1-9]|1[0-2]):([0-5]\d) (AM|PM) ([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(report.lastUpdated);
  if (!parts || !months.includes(parts[4]) || !Object.hasOwn(report, 'snowBase')) throw new Error('Unrecognized Aspen snow report');
  const [, h, m, period, month, day, year] = parts;
  const date = [year, String(months.indexOf(month) + 1).padStart(2,'0'), day.padStart(2,'0')].join('-');
  if (!validDate(date)) throw new Error('Invalid Aspen report date');
  const hour = Number(h) % 12 + (period === 'PM' ? 12 : 0);
  const at = resortInstant('colorado', date, String(hour).padStart(2,'0') + ':' + m);
  // The operator publishes local wall time without an offset. An autumn clock
  // change can give the same issue time to two different instants.
  for (const other of [at - 3600000, at + 3600000]) {
    const wall = wallTime('colorado', other);
    if (wall.date === date && wall.minutes === hour * 60 + Number(m)) throw new Error('Ambiguous Aspen report time');
  }
  const cm = depth(report.snowBase?.centimeters), inches = depth(report.snowBase?.inches);
  // The board also publishes zero placeholders for mountains closed for the season.
  const usable = report.status === 'Open' && cm !== null && inches !== null && Math.abs(cm - inches * 2.54) <= 1.8;
  return [{ area: 'base', date, sourceUpdatedAt: new Date(at).toISOString(), depthCm: usable ? cm : null }];
}

export function parseOperatorDepth(resort, body, received) {
  const { parse, areas } = sources[resort];
  const today = resortClock(RESORT_REGISTRY[resort].regionId, received).date;
  const rows = parse(body, areas);
  const past = rows.filter(r => validDate(r.date) && r.date <= today &&
    (!r.sourceUpdatedAt || Date.parse(r.sourceUpdatedAt) <= +received));
  const current = past.filter(r => r.date === today);
  const evidence = Object.keys(areas).flatMap(area => {
    const values = current.filter(r => r.area === area);
    const unique = new Set(values.map(r => r.depthCm + '|' + r.sourceUpdatedAt));
    return unique.size === 1 && values[0].depthCm !== null ? [values[0]] : [];
  });
  const sourceDate = past.map(r => r.date).sort().at(-1) ?? null;
  return { sourceDate, rows: evidence, status: evidence.length ? 'reported' :
    sourceDate && sourceDate < today ? 'stale' : 'no-current-depth' };
}

async function readReport(response) {
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > 1024 * 1024) throw new Error('Oversized operator report');
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

// A normal result consumes one daily poll. A crashed worker or transient failure can
// retry after an hour. A superseded worker cannot finalize the newer worker's claim.
export async function collectOperatorDepth(journal, { clock = () => new Date(), request = fetch } = {}) {
  const claim = journal.prepare(`INSERT INTO operator_depth_polls VALUES (?,?,?,1,'pending',NULL,NULL)
    ON CONFLICT(resort,date) DO UPDATE SET started=excluded.started, attempts=attempts+1,status='pending',finished=NULL
    WHERE (status='pending' OR status LIKE 'operator-%') AND attempts < 3 AND started<=excluded.started-3600000`);
  const finish = journal.prepare('UPDATE operator_depth_polls SET status=?,finished=?,sourceDate=? WHERE resort=? AND date=? AND started=?');
  const insert = journal.prepare('INSERT OR IGNORE INTO operator_depth_reports VALUES (?,?,?,?,?,?)');
  for (const [id, source] of Object.entries(sources)) {
    const start = clock();
    const { date, hour } = resortClock(RESORT_REGISTRY[id].regionId, start);
    if (hour < 16 || !claim.run(id,date,+start).changes) continue;
    let result, received;
    try {
      const body = await readReport(await request(source.url,{ signal: AbortSignal.timeout(12000) }));
      received = clock();
      if (+received < +start || resortClock(RESORT_REGISTRY[id].regionId, received).date !== date)
        throw new Error('Local reporting date changed');
      result = parseOperatorDepth(id,body,received);
    } catch (error) {
      received = clock();
      result = { status: failureLabel('operator',error), sourceDate: null, rows: [] };
    }
    journal.exec('BEGIN IMMEDIATE');
    try {
      if (finish.run(result.status,+received,result.sourceDate,id,date,+start).changes) {
        for (const r of result.rows) insert.run(id,date,r.area,r.depthCm,r.sourceUpdatedAt,+received);
      }
      journal.exec('COMMIT');
    } catch (error) { journal.exec('ROLLBACK'); throw error; }
  }
}

export function operatorDepthReport(journal, asOf, trial) {
  const polls = journal.prepare('SELECT date,status,sourceDate,attempts,finished FROM operator_depth_polls WHERE resort=? AND date BETWEEN ? AND ? AND COALESCE(finished,started)<=? ORDER BY date');
  const readings = journal.prepare('SELECT date,area,depthCm,sourceUpdatedAt,received FROM operator_depth_reports WHERE resort=? AND date BETWEEN ? AND ? AND received<=? ORDER BY date,area');
  return Object.entries(sources).filter(([id]) => !trial || trial.members.some(r => r.id === id)).map(([id, s]) => {
    const last = trial?.lastDate ?? resortClock(RESORT_REGISTRY[id].regionId,asOf).date;
    const args = [id,trial?.firstDate ?? shiftDate(last,-6),last,+asOf];
    return { resort:id, source:s.source, areaCount:Object.keys(s.areas).length, polls:polls.all(...args), readings:readings.all(...args).map(({area,received,...row}) =>
      ({ ...row, area:s.areas[area], receivedAt:new Date(received).toISOString() })) };
  });
}
