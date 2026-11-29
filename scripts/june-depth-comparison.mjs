import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { projectedOpeningDepth, correctedDepth } from '../src/sim/openingDepth.ts';
import { scoringStation } from '../server/engine-validation.mjs';
import { parseStationData, regionalSnowStationUrl } from '../server/station-observations.mjs';
import { depthScores } from '../server/station-depth-shadow.mjs';
import { shiftDate } from '../server/opening-journal.mjs';
import { resortInstant } from '../server/morning-depth.mjs';
import { distanceKm } from './resort-import/weather.mjs';

// Coordinates and sensor elevations are from DWR station metadata and NRCS site 846.
const sites = [
  ['MHP','Mammoth Pass',37.612400,-119.031746,9300],
  ['AGP','Agnew Pass',37.726631,-119.141731,9450],
  ['DAN','Dana Meadows',37.898045,-119.258808,9760],
  ['TUM','Tuolumne Meadows',37.876215,-119.349968,8500],
  ['TES','Tioga Pass Entrance',37.910870,-119.258507,9945],
  ['GEM','Gem Pass',37.78,-119.17,10750],
  ['JMS','June Mountain Summit',37.74,-119.072720,10153],
  ['JMW','June Mountain Weather Plot',null,null,null],
  ['846:CA:SNTL','Virginia Lakes Ridge',38.07298,-119.23433,9400],
];

export async function compareJuneSources(rows, from, through, edition) {
  const resort = RESORT_LIST.find(r => r.id === 'june-ca');
  const target = scoringStation(resort);
  const sector = await loadResortSectorTerrain(resort.id);
  const prepared = [];
  for (const revision of new Set(rows.map(r => r.revision))) {
    const feed = await edition(resort.id, revision);
    if (!feed) continue;
    const group = rows.filter(r => r.revision === revision && r.date === feed.forecastDate && r.station === target.id);
    const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
    const depth = snap => snap.baseDepthCm + target.elevationFraction * (snap.summitDepthCm - snap.baseDepthCm);
    const opening = depth(engine.setLiveFeed(feed, 8));
    for (const row of group) {
      const slot = feed.hourlySlots.find(s => s.hour === row.hour);
      const grid = slot.baseSnowDepthCm + target.elevationFraction * (slot.summitSnowDepthCm - slot.baseSnowDepthCm);
      if (Math.abs(grid-row.weather)>0.001 || Math.abs(depth(engine.solveAtHour(row.hour))-row.current)>0.001)
        throw new Error('Forecast edition differs from its issued values');
      const cutoff = Math.min(Date.parse(row.issuedAt), feed.fetchedAtMs, resortInstant(resort.regionId, row.date, '08:00'),
        resortInstant(resort.regionId, feed.localTimeIso.slice(0,10), feed.localTimeIso.slice(11,16)));
      prepared.push({ row, feed, opening, cutoff });
    }
  }
  const results = [];
  for (const [id,name,lat,lon,ft] of sites) {
    const provider = id.includes(':') ? 'SNOTEL' : 'CDEC';
    const station = { id, provider, depth: true };
    const url = regionalSnowStationUrl(station, shiftDate(from,-1), shiftDate(through,1));
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(name + ' HTTP ' + response.status);
    const raw = await response.json();
    const samples = parseStationData(station, raw).filter(s => s.metric === 'depthCm').sort((a, b) => b.at - a.at);
    const elevationM = ft === null ? null : ft * 0.3048;
    const fraction = elevationM === null ? NaN : (elevationM - resort.baseElevationM) / (resort.summitElevationM - resort.baseElevationM);
    const eligibleElevation = fraction >= 0 && fraction <= 1;
    const paired = prepared.map(({row,feed,opening,cutoff}) => {
      const sample = eligibleElevation && samples.find(s => s.at <= cutoff && cutoff - s.at <= 12 * 3600000);
      const profile = sample ? projectedOpeningDepth(feed, target.elevationFraction, { fraction, depthCm: sample.value }) : undefined;
      return { ...row, candidate: correctedDepth(profile, opening, row.current), anchorAt: sample ? new Date(sample.at).toISOString() : null };
    });
    const anchored = paired.filter(r=>r.anchorAt);
    results.push({id,name,provider,elevationM,eligibleElevation,distanceKm:lat===null?null:distanceKm(resort.latitudeDeg,resort.longitudeDeg,lat,lon),
      url,validSensorHours:samples.length,onTimeByObservationClockDates:[...new Set(anchored.map(r=>r.date))],...depthScores(paired),
      dates:[...new Set(paired.map(r=>r.date))].map(date=>({date,...depthScores(paired.filter(r=>r.date===date))}))});
  }
  return { from, through, retrievedAt:new Date().toISOString(), independentTarget:target.id, archivedMatchedHours:rows.length,
    replayableMatchedHours:prepared.length, originalReceiptTimes:'unknown', results };
}
