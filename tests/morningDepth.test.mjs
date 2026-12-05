import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { openJournal } from '../server/opening-journal.mjs';
import { morningDepthCoverage, recordMorningEdition, resortInstant } from '../server/morning-depth.mjs';
import { saveOpeningDepthInputs } from '../server/station-depth-shadow.mjs';
import { scoringStation } from '../server/engine-validation.mjs';

it('distinguishes first forecast basis, timely receipt, stale readings and arrivals at the deadline', async () => {
  const dir = await mkdtemp(join(tmpdir(),'ski-morning-depth-'));
  const day = '2026-11-28', utc = h => Date.parse(day + 'T' + h + ':00Z');
  const journal = openJournal(dir,new Date(utc('08:00')));
  try {
    const resort = RESORT_LIST.find(r=>r.id==='june-ca'), station = scoringStation(resort);
    const save = (at, received) => saveOpeningDepthInputs(journal,resort,station,[{metric:'depthCm', at, value:12}],new Date(received));
    const inspect = () => morningDepthCoverage(journal,resort,day,{cutoffLocal:'09:00',cutoffSource:'dated-primary-lift-hours'},new Date(utc('20:00')));
    const early = {resortId:resort.id, forecastDate:day, completeForecast:true, openingSnowpack:{}, depthTrendAvailable:true,
      fetchedAtMs:utc('14:00'),publication:{revision:'first'}};
    recordMorningEdition(journal,resort,early,utc('14:05'));
    recordMorningEdition(journal,resort,{...early,publication:{revision:'later'}},utc('15:15'));
    expect(inspect()).toMatchObject({status:'no-recorded-eligible-reading',firstEdition:{revision:'first',basis:'weather',beforeOpening:true,
      reason:'no-accepted-station-reading-in-edition'}});
    // Promoted regional depth stations (e.g. Whistler BC Snow Survey 3A20P) record station basis honestly.
    const whistler = RESORT_LIST.find(r=>r.id==='whistler-bc');
    recordMorningEdition(journal, whistler, {
      resortId: whistler.id, forecastDate: day, completeForecast: true, depthTrendAvailable: true,
      fetchedAtMs: utc('14:00'), publication: { revision: 'whistler-first' },
      snotel: { triplet: '3A20P', stationName: 'Callaghan Creek', snowDepthCm: 48, observedDate: day, observedAt: new Date(utc('13:00')).toISOString() },
      openingSnowpack: { baseDepthCm: 20, summitDepthCm: 140, freshSnowCm: 5, source: { kind: 'station', name: 'Callaghan Creek', observedAt: new Date(utc('13:00')).toISOString() } },
    }, utc('14:05'));
    expect(morningDepthCoverage(journal, whistler, day, { cutoffLocal: '08:30', cutoffSource: 'dated-primary-lift-hours' }, new Date(utc('20:00'))).firstEdition)
      .toMatchObject({ revision: 'whistler-first', basis: 'station', station: '3A20P', beforeOpening: true });
    save(utc('03:00'),utc('13:00')); // Too old for the modeled 08:00 opening.
    expect(inspect().status).toBe('reading-too-old');
    save(utc('15:00'),utc('17:00'));
    expect(inspect().status).toBe('received-after-opening');
    save(utc('16:30'),utc('16:31')); // After the modeled cutoff even though the chair opens at 09:00.
    expect(inspect().status).toBe('received-after-opening');
    save(utc('15:00'),utc('15:20')); // An independent, earlier recorded receipt.
    expect(inspect()).toMatchObject({status:'available-before-opening',receivedBy:new Date(utc('15:20')).toISOString(),ageMinutes:120});
    expect(new Date(resortInstant('bc_coast',day,'08:00')).toISOString()).toBe('2026-11-28T15:00:00.000Z');
  } finally {journal.close(); await rm(dir,{recursive:true,force:true});}
});
