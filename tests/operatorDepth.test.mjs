import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseOperatorDepth, collectOperatorDepth, operatorDepthReport } from '../server/operator-depth.mjs';
import { openJournal } from '../server/opening-journal.mjs';

const zao = 'zao-onsen-jp', rus = 'rusutsu-jp';
const received = new Date('2026-11-28T16:15:00+09:00');
const row = (area,cm,time = '2026/11/28 07:15') => `<tr><td><a href="/area/area-${area}/">滑走</a></td>
  <td data-title="積雪量">${cm}<span>cm</span></td><td data-title="更新日時">${time}</td></tr>`;
const table = (...rows) => '<table><tr><th>エリア名</th><th>積雪量</th><th>更新日時</th></tr>'+rows.join('')+'</table>';
const rusutsu = (date,cm) => JSON.stringify(Object.fromEntries(['west','east','isola'].map(k =>
  [k,{first:[{d:date,s:cm,s24v:42}],total:1500}])));

it('uses named areas, original update precision and JST, rejecting blank, future, invalid and conflicting measurements', () => {
  const body = table(row('chuo',0),row('chuo',0),row('utopia',''),row('paradise',20),row('paradise',30),
    row('juhyosancho',45,'2026/11/28 18:00'),row('uwanodai',40,'2026/02/30 16:00'),row('unmapped',80));
  expect(parseOperatorDepth(zao,body,received)).toEqual({sourceDate:'2026-11-28',status:'reported',
    rows:[{area:'chuo',date:'2026-11-28',depthCm:0,sourceUpdatedAt:'2026-11-27T22:15:00.000Z'}]});
  expect(()=>parseOperatorDepth(zao,'<html>Unexpected provider response</html>',received)).toThrow();
  expect(()=>parseOperatorDepth(zao,body+body,received)).toThrow();
  expect(parseOperatorDepth(rus,rusutsu('2026-10-23',35),received)).toMatchObject({sourceDate:'2026-10-23',status:'stale',rows:[]});
  expect(parseOperatorDepth(rus,rusutsu('2026-11-28',null),received)).toMatchObject({status:'no-current-depth',rows:[]});
  expect(parseOperatorDepth(rus,rusutsu('2026-11-28','0'),received).rows).toHaveLength(3);
  expect(parseOperatorDepth(rus,rusutsu('2026-11-28','0'),received).rows[0]).toMatchObject({depthCm:0,sourceUpdatedAt:null});
  expect(()=>parseOperatorDepth(rus,'{}',received)).toThrow();
});

it('runs once per completed local day across workers and restarts, and retries a failed source independently', async () => {
  const dir = await mkdtemp(join(tmpdir(),'operator-depth-'));
  let journal = openJournal(dir);
  const second = openJournal(dir);
  let asOf = new Date('2026-11-28T15:55:00+09:00');
  const calls = {zao:0,rus:0};
  const aspen = [];
  const options = {clock:()=>asOf, request:async url => {
    if (url.includes('zaomountain')) { calls.zao++; return new Response(table(row('chuo',20))); }
    if (new URL(url).hostname === 'www.aspensnowmass.com') {
      aspen.push(new URL(url).searchParams.get('mountain'));
      return Response.json({lastUpdated:'04:33 AM Nov 27, 2026',status:'Open',snowBase:{centimeters:'33',inches:'13'}});
    }
    calls.rus++;
    return calls.rus === 1 ? new Response(null,{status:503}) : new Response(rusutsu('2026-11-28','8'));
  }};
  try {
    await collectOperatorDepth(journal,options);
    expect(calls).toEqual({zao:0,rus:0});
    expect(aspen.sort()).toEqual(['AspenHighlands','AspenMountain','Buttermilk','Snowmass']);
    asOf = received;
    await Promise.all([collectOperatorDepth(journal,options),collectOperatorDepth(second,options)]);
    expect(calls).toEqual({zao:1,rus:1});
    expect(operatorDepthReport(journal,asOf)[1].polls[0].status).toBe('operator-http-503');
    expect(operatorDepthReport(journal,new Date(+asOf-1))[0].readings).toHaveLength(0);
    journal.close(); journal = openJournal(dir);
    await collectOperatorDepth(journal,options);
    asOf = new Date(+received+3600000);
    await collectOperatorDepth(journal,options);
    await collectOperatorDepth(journal,options);
    expect(calls).toEqual({zao:1,rus:2});
    expect(aspen).toHaveLength(4);
    const [z,r] = operatorDepthReport(journal,asOf);
    expect(z.readings[0]).toMatchObject({area:'Chuo',depthCm:20,receivedAt:received.toISOString()});
    expect(r.polls[0]).toMatchObject({attempts:2,status:'reported'});
    expect(r.readings).toHaveLength(3);
    const trial = {members:[{id:zao}],firstDate:'2026-11-21',lastDate:'2026-11-27'};
    expect(operatorDepthReport(journal,asOf,trial)).toMatchObject([{resort:zao,polls:[],readings:[]}]);
  } finally {journal.close();second.close();await rm(dir,{recursive:true,force:true});}
});

it('keeps Aspen mountain depths, units and local source times separate from closed or stale reports', () => {
  const received = new Date('2026-11-28T23:40Z');
  const body = (updated, cm, inches, status = 'Open') => JSON.stringify({
    lastUpdated: updated, status, snowBase: {centimeters: cm, inches}, snow24Hours: {centimeters:'3',inches:'1'},
  });
  const stamp = '04:33 AM Nov 28, 2026';
  const parse = (input, at = received) => parseOperatorDepth('ikon-asn-sm', input, at);
  expect(parse(body(stamp, '46', '18'))).toMatchObject({status:'reported',rows:[{depthCm:46,sourceUpdatedAt:'2026-11-28T11:33:00.000Z'}]});
  expect(parse(body(stamp, '0', '0','Closed'))).toMatchObject({status:'no-current-depth',rows:[]});
  expect(parse(body(stamp, '0', '0'))).toMatchObject({status:'reported',rows:[{depthCm:0}]});
  expect(parse(body(stamp, '46', '3'))).toMatchObject({status:'no-current-depth',rows:[]});
  expect(parse(body('04:33 AM Nov 27, 2026','46','18'))).toMatchObject({status:'stale',rows:[]});
  expect(parse(body('10:33 PM Nov 28, 2026','46','18')).rows).toEqual([]);
  expect(() => parse(body('01:30 AM Nov 1, 2026','46','18'))).toThrow('Ambiguous');
  expect(() => parse(body('02:30 AM Mar 8, 2026','46','18'))).toThrow();
});
