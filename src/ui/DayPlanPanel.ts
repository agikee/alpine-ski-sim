import { IS_HEAVENLY_BETA, IS_SITES_DEMO } from '../deployment.ts';
import { buildDayPlan, explainDayPlan, planTiming } from '../sim/dayPlan.ts';
import { forecastSource, openingDepthDescription, PILOT_RESORT } from '../sim/forecastTrust.ts';
import { formatHourLabel, type MountainConditionsSnapshot } from '../sim/MountainConditionsEngine.ts';
import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import { formatDisplaySectorName, formatDisplayTrailName } from '../sim/resorts/displayNames.ts';
import { resortStatusPage, vailStatusPage } from '../sim/resorts/importedResorts.ts';
import { getResortOfficialLinks } from '../sim/resorts/officialLinks.ts';
import { hasMappedSlope } from './PassDirectory.ts';
import type { RiderProfile, TrailDifficulty } from '../sim/types.ts';
import type { OperationsObservation } from '../sim/forecastTrust.ts';
import type { ForecastPilot } from './ForecastPilot.ts';

export interface DayPlanRenderParams {
  planPanel: HTMLElement;
  snap: MountainConditionsSnapshot;
  sector: ResortSectorTerrain;
  riderProfile: RiderProfile;
  maximum: TrailDifficulty;
  start: number;
  sourceLine: string;
  operations: OperationsObservation | undefined;
  liveHour: number | undefined;
  queue: number | undefined;
  waitRange: readonly [number, number] | undefined;
  pilot: ForecastPilot | null;
  markPlanWindow: (hour: number) => void;
}

export function renderDayPlanPanel(params: DayPlanRenderParams): void {
  const {
    planPanel,
    snap,
    sector,
    riderProfile,
    maximum,
    start,
    sourceLine,
    operations,
    liveHour,
    queue,
    waitRange,
    pilot,
    markPlanWindow,
  } = params;

  const find = (id: string) => planPanel.querySelector<HTMLElement>(id)!;
  const depthSource = openingDepthDescription(snap);
  const pilotPanel = find('#forecast-pilot');
  pilotPanel.hidden = IS_SITES_DEMO || IS_HEAVENLY_BETA || snap.resort.id !== PILOT_RESORT;
  if (!pilotPanel.hidden && pilot) pilot.render(pilotPanel, sector.trailSummaries);
  find('#plan-resort').textContent = snap.resort.name;
  find('#plan-point-forecast').hidden = !hasMappedSlope(snap.resort.id) || IS_SITES_DEMO || IS_HEAVENLY_BETA;
  find('#plan-depth-source').textContent = depthSource;
  const primaryLiftStatus = operations?.lift === 'closed' ? 'Primary lift reported closed'
    : operations?.lift === 'open' ? 'Primary lift reported open' : '';
  const verifiedHours = operations?.hours
    ? `Verified lift hours ${formatHourLabel(operations.hours.open)}–${formatHourLabel(operations.hours.close)}` +
      (operations.hours.close > 16 ? ' (snow model covers 08:00–16:00)' : '')
    : '';
  const statusParts = [primaryLiftStatus, verifiedHours].filter(Boolean);
  const showBetaUnverified = IS_HEAVENLY_BETA && snap.resort.id === PILOT_RESORT && snap.weatherObservation && !statusParts.length;
  const displayPodName = formatDisplaySectorName(sector.spec.podName);
  find('#plan-source').textContent = [displayPodName, sourceLine, ...statusParts,
    ...(showBetaUnverified ? ['Lift status unverified'] : [])].join(' · ');
  find('#plan-source').title = sector.spec.podName;
  if (hasMappedSlope(snap.resort.id)) find('#plan-source').append(sector.spec.returnToLift
    ? (statusParts.length ? ' · Rider-tested lift return' : ' · Rider-tested lift return · Lift status unverified')
    : ' · Mapped descent · Lift return unverified');
  const source = forecastSource(snap);
  find('#plan-context').textContent = source === 'Weather forecast'
    ? 'Modeled lap windows · resort time' : 'Simulation preview · resort time';
  const assumptions = planTiming(sector, queue, maximum);
  const planLift = sector.podLifts[assumptions.liftIdx ?? 0];
  if (assumptions.liftTimeSource) {
    const minutes = Math.round(assumptions.liftSec / 30) / 2;
    const duration = minutes > 0 ? `About ${minutes} min` : 'Under ½ min';
    const timeSrc = { estimated: 'Map-based estimate', recorded: 'Timed lift ride', published: 'Operator ride time',
      nominal: 'Nominal ride estimate', supplied: '' }[assumptions.liftTimeSource];
    if (timeSrc) find('#plan-context').append(` · ${timeSrc}`);
    find('#plan-context').append(` · ${duration} on the lift at normal speed, plus the queue and descent.`);
  }
  find('#plan-lift').textContent = assumptions.liftReturnVerified === false
    ? `Runs near ${planLift.name}`
    : `Lap ${planLift.name}`;
  const officialLinks = getResortOfficialLinks(snap.resort);
  const statusLink = find('#plan-official-status');
  const statusUrl = officialLinks.statusUrl ?? resortStatusPage(snap.resort.id);
  if (statusUrl) statusLink.setAttribute('href', statusUrl);
  else statusLink.removeAttribute('href');
  find('#plan-epic-app').hidden = !vailStatusPage(snap.resort.id);
  const camsLink = planPanel.querySelector<HTMLAnchorElement>('#plan-official-cams');
  if (camsLink) {
    camsLink.hidden = !officialLinks.webcamsUrl;
    if (officialLinks.webcamsUrl) camsLink.href = officialLinks.webcamsUrl;
  }
  const map = planPanel.querySelector<HTMLAnchorElement>('#plan-official-map')!;
  map.hidden = !snap.resort.officialTrailMapUrl;
  if (snap.resort.officialTrailMapUrl) map.href = snap.resort.officialTrailMapUrl;
  const legs = buildDayPlan(snap, sector, riderProfile, maximum, start, operations, assumptions, liveHour);
  find('#plan-why').hidden = !legs.length;
  find('#plan-strategy').textContent = legs.length ? explainDayPlan(legs, riderProfile, maximum) : '';
  const list = find('#plan-legs');
  if (!legs.length) {
    const message = document.createElement('li');
    message.className = 'plan-pause';
    message.textContent = operations?.hours && operations.hours.close > 16
      ? `The modeled daylight snow window ends at 16:00. Verified primary lift hours run until ${formatHourLabel(operations.hours.close)}.`
      : 'The modeled ski day ends at 16:00.';
    list.replaceChildren(message);
    return;
  }
  list.replaceChildren(...legs.map((leg) => {
    const row = document.createElement('li');
    row.dataset.startHour = String(leg.start);
    row.dataset.endHour = String(leg.end);
    const time = document.createElement('span');
    time.className = 'plan-time';
    time.textContent = `${formatHourLabel(leg.start)}–${formatHourLabel(leg.end)}`;
    row.append(time);
    if (leg.trail) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'plan-preview';
      button.dataset.planTrail = String(leg.trail.trailIdx);
      button.dataset.planHour = String(leg.start);
      button.setAttribute('aria-label', `Preview ${formatDisplayTrailName(leg.trail.name)} at ${formatHourLabel(leg.start)}`);
      const name = document.createElement('strong');
      name.textContent = formatDisplayTrailName(leg.trail.name);
      name.title = leg.trail.name;
      const detail = document.createElement('span');
      detail.append(`${leg.trail.difficulty} · ${leg.surface}`);
      if (leg.timing) {
        const skiTimeEl = document.createElement('span');
        skiTimeEl.className = 'plan-ski-time';
        skiTimeEl.textContent = ` · ~${Math.round(leg.timing.ridingMinutes)} min skiing`;
        detail.append(skiTimeEl);
      }
      const arrow = document.createElement('span');
      arrow.className = 'plan-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      button.append(name, detail, arrow);
      row.append(button);
    } else {
      const message = document.createElement('span');
      message.className = 'plan-pause';
      message.textContent = leg.pause === 'closed' ? 'Resort status or published lift hours rule out these laps.' : leg.pause === 'lift' ? 'Wait for the lift · modeled hold' : leg.pause === 'difficulty'
        ? (leg.reason ? 'No lift-connected runs within your difficulty limit.' : 'No runs in this sector within your difficulty limit.')
        : leg.pause === 'access' ? 'A lift connection is needed for the runs within your difficulty limit.'
        : leg.pause === 'cover' ? 'No continuous snow cover forecast on these runs.' : 'Trail forecast unavailable.';
      row.append(message);
    }
    if (leg.reason || leg.fallback || leg.timing) {
      const reason = document.createElement('p');
      reason.className = 'plan-reason';
      const timingNote = leg.timing && (leg.timing.queueSec === undefined
        ? 'Ski time estimate is before queue time.'
        : `Includes simulated waiting. ${waitRange ? `Most recent riders waited ${Math.floor(waitRange[0])}–${Math.ceil(waitRange[1])} sec.` : 'Too few boardings for a typical range.'}`);
      reason.textContent = [leg.reason, timingNote, leg.fallback].filter(Boolean).join(' ');
      row.append(reason);
    }
    return row;
  }));
  markPlanWindow(snap.selectedHour);
}
