import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';

// Keep the human scorecard small. The sibling JSON has all per-date counts, timestamps and revisions.
export function dailyScorecard(report) {
  const counts = report.currentOpenings;
  const lines = ['# Daily resort validation', '', 'Generated ' + report.generatedAt + '. All opening times use the resort’s local clock.',
    '', `Current openings · ${counts.timely} timely, ${counts.missed} missed, ${counts.pending} pending, ${counts.unmonitored} unmonitored.`,
    `Common seven-day trial · ${report.trial.firstDate} to ${report.trial.lastDate}. ${report.trial.settledDays} of 7 opening dates assessed for every resort.`,
    '', '## Opening coverage', '', '| Resort | Local date | Cutoff | Mac edition | First saved (UTC) | Scoring archive¹ |',
    '|---|---|---|---|---|---|'];
  for (const resort of report.resorts) {
    const day = resort.days.at(-1), o = day.opening, archive = day.trailForecastArchive;
    const archiveLabel = !archive ? 'Unavailable' : archive.issuedTrailHours
      ? (archive.beforeOpening ? 'Before opening' : 'After cutoff') + ' · ' + archive.issuedTrailHours + ' trail-hours' : 'No issued trail-hours';
    lines.push(`| ${resort.name} | ${day.date} | ${o.cutoffLocal} (${o.cutoffSource === 'modeled-08:00' ? 'modeled' : 'primary lift'}) | ${o.status}${o.reason ? ' · ' + o.reason : ''} | ${o.firstSavedAt ?? '—'} | ${archiveLabel} |`);
  }
  lines.push('', '¹ The archive freezes forecasts for later trail scoring. Local capture begins at 06:00. Heavenly has a separate cloud capture.',
    '', '## Independent observations over the last seven local dates', '',
    'Each station cell gives the matched hours and mean absolute errors for the model and weather baseline on those same hours. A dash means the evidence could not be scored.',
    '', '| Resort | Last depth / temperature reading (UTC) | Last station poll | Depth · n, model / baseline (cm) | Temperature · n, model / baseline (°C) | Firsthand reports / matched trail-hours |',
    '|---|---|---|---|---|---|');
  const metric = m => !m ? 'Unavailable' : !m.matched ? '0 · — (' + m.gap + ')' :
    m.matched + ' · ' + m.modelMae.toFixed(2) + ' / ' + m.weatherBaselineMae.toFixed(2);
  for (const resort of report.resorts) {
    const last = resort.lastIndependentReading, metrics = resort.stationMetrics, trail = resort.trailSurfaces;
    lines.push(`| ${resort.name} | ${last?.depthCm ?? '—'} / ${last?.tempC ?? '—'} | ${resort.lastStationPoll ? resort.lastStationPoll.outcome + ' · ' + resort.lastStationPoll.at : 'No recorded poll'} | ${metric(metrics?.depthCm)} | ${metric(metrics?.tempC)} | ${trail ? trail.firsthandReports + ' / ' + trail.matchedTrailHours : 'Unavailable'} |`);
  }
  lines.push('', 'The JSON includes each local date, forecast revision, station polling result, and firsthand surface scores. Station errors describe conditions at the measuring station.', '');
  lines.push('## Morning snow-depth inputs', '',
    'Latest resort-local opening. Times of observation and receipt are UTC. Age is measured at first chair, or at report time for a pending opening.',
    '', '| Resort | Date / local cutoff | Availability | Observed / received by (UTC) | Age (min) | First saved forecast used |',
    '|---|---|---|---|---:|---|');
  for (const resort of report.resorts) {
    const day = resort.days.at(-1), m = day.morningDepth;
    if (!m) continue;
    const first = m.firstEdition;
    const detail = first?.station ?? first?.reason?.replaceAll('-', ' ');
    const source = first ? [first.basis, detail, first.beforeOpening ? null : 'late edition'].filter(Boolean).join(' · ')
      : 'Edition evidence unavailable';
    lines.push(`| ${resort.name} | ${day.date} / ${day.opening.cutoffLocal} | ${m.status.replaceAll('-', ' ')} | ${m.observedAt ?? '—'} / ${m.receivedBy ?? '—'} | ${m.ageMinutes ?? '—'} | ${source} |`);
  }
  lines.push('');
  const learning = report.feedbackLearning;
  if (report.depthShadow?.resorts) {
    lines.push('### Opening snow depth experiment', '', 'Forecasts issued in the last seven days. Errors in cm use the same independently observed station-hours. The two Utah resorts share a station.',
      '', '| Resort | Issued | Matched (dates) | Matched with station input | Candidate MAE | Current MAE | Weather MAE | Better / worse / tied hours |',
      '|---|---:|---:|---:|---:|---:|---:|---|');
    for (const row of report.depthShadow.resorts) {
      const errors = [row.candidate, row.current, row.weather].map(n => n?.toFixed(2) ?? '—').join(' | ');
      const outcomes = row.outcomes;
      lines.push(`| ${SIMULATOR_REGISTRY[row.resort].name} | ${row.depthStation ? row.issued : 'No eligible depth station'} | ${row.matched} (${row.days}) | ${row.stationAnchored} | ${errors} | ${outcomes ? [outcomes.improved,outcomes.worsened,outcomes.tied].join(' / ') : '—'} |`);
    }
    lines.push('');
  } else if (report.depthShadow) lines.push('Opening snow depth comparison unavailable.', '');
  const june = report.juneStationTrial?.resorts?.[0];
  if (june) lines.push(`June private station trial · Virginia Lakes Ridge input, Mammoth Pass scoring station. ${june.issued} issued hours, ${june.matched} matched, ${june.stationAnchored} matched with station input. Candidate / current / weather MAE (cm): ${[june.candidate,june.current,june.weather].map(v=>v?.toFixed(2) ?? '—').join(' / ')}.`, '');
  if (report.japanDepthTrial?.resorts?.length) {
    lines.push('## Japan snow-depth trial', '',
      'Errors use later hourly measurements at the named gauge. The last column shows how far readings differed at a second, lower station closer to the resort.', '',
      '| Resort · gauge | Issued | Matched (dates) | Matches with pre-opening input | Candidate / current / weather / unchanged morning depth MAE (cm) | Mean gauge difference (cm) |',
      '|---|---:|---:|---:|---|---|');
    for (const row of report.japanDepthTrial.resorts) {
      const anchored = row.withOpeningInput;
      const errors = [anchored.candidate, anchored.current, anchored.weather, anchored.persistence].map(v => v?.toFixed(2) ?? '—').join(' / ');
      const difference = row.meanGaugeDifferenceCm?.toFixed(2) ?? '—';
      lines.push(`| ${SIMULATOR_REGISTRY[row.resort].name} · ${row.station} | ${row.issued} | ${row.matched} (${row.days}) | ${anchored.matched} | ${errors} | ${difference} · ${row.nearbyStation}, ${row.pairedGaugeHours} paired hours |`);
    }
    lines.push('');
  } else if (report.japanDepthTrial?.status === 'unavailable') lines.push('Japan snow-depth trial unavailable.', '');
  if (report.daytimeDepth?.resorts) {
    lines.push('## Daytime depth forecast from the 07:00 gauge', '',
      'All errors in a row use the same issued weather edition, morning reading and later measured hours. The JSON includes per-date and forecast precipitation breakdowns.', '',
      '| Resort | Issued | Paired | Dates | Current / elevation / fitted / constant morning depth error (cm) |',
      '|---|---:|---:|---:|---|');
    for (const row of report.daytimeDepth.resorts) {
      const s = row.paired;
      const errors = [s?.current, s?.elevation, s?.candidate, s?.persistence].map(v => v?.toFixed(2) ?? '—').join(' / ');
      const evidence = !row.depthStation ? 'No eligible gauge' : row.observationsAvailable === false ? 'Observation store unavailable' : errors;
      lines.push(`| ${SIMULATOR_REGISTRY[row.resort].name} | ${row.issued} | ${s?.hours ?? 0} | ${s?.dates ?? 0} | ${evidence} |`);
    }
    lines.push('');
  } else if (report.daytimeDepth?.status === 'unavailable') lines.push('Daytime depth comparison unavailable.', '');
  if (report.operatorDepth?.length) {
    lines.push('## Operator-reported snow depth by area', '',
      'Each value comes from the resort’s own daily report. Hourly gauge scores and firsthand trail scores use separate observations.', '',
      '| Resort | Latest local poll | Latest source date | Reporting areas on poll date |',
      '|---|---|---|---|');
    for (const resort of report.operatorDepth) {
      const last = resort.polls.at(-1);
      const areas = resort.readings.filter(r => r.date === last?.date).map(r => r.area + ' ' + r.depthCm + ' cm');
      lines.push(`| ${SIMULATOR_REGISTRY[resort.resort].name} | ${last ? last.date + ' · ' + last.status : 'Awaiting first poll'} | ${last?.sourceDate ?? '—'} | ${areas.length}/${resort.areaCount} · ${areas.join(', ') || '—'} |`);
    }
    lines.push('');
  }
  const withOps = report.resorts.filter(r => r.operations);
  if (withOps.length) {
    const configured = withOps.filter(r => r.operations.configuredProvider);
    const observed = configured.filter(r => r.operations.state === 'observed');
    const linkOnly = withOps.filter(r => !r.operations.configuredProvider && r.operations.statusPageUrl);
    lines.push('## Operator lift and trail status', '',
      `Configured feeds · ${configured.length} resorts (${observed.length} observed today). Official status links only · ${linkOnly.length} resorts.`,
      '', '| Resort | Local date | Provider | Status | Observed (UTC) | Primary lift | Matched lifts / trails |',
      '|---|---|---|---|---|---|---|');
    for (const resort of withOps) {
      const op = resort.operations;
      if (!op.configuredProvider && !op.statusPageUrl) continue;
      const provider = op.configuredProvider ?? 'link-only';
      const state = op.configuredProvider ? op.state.replaceAll('-', ' ') : 'unverified (status link)';
      const counts = op.state === 'observed' ? `${op.matchedLifts} / ${op.matchedTrails}` : '—';
      lines.push(`| ${resort.name} | ${resort.localDate} | ${provider} | ${state} | ${op.observedAt ?? '—'} | ${op.primaryLift} | ${counts} |`);
    }
    lines.push('');
  }
  const nws = report.regionalWeatherShadow;
  if (nws?.summary && (nws.summary.cachedGrids > 0 || nws.summary.issuedHours > 0 || nws.summary.futureHours > 0)) {
    const s = nws.summary;
    const p = s.paired;
    const fmt = v => (Number.isFinite(v) ? v.toFixed(2) : '—');
    lines.push('## Regional weather shadow (NWS)', '',
      `Private pre-target-hour NWS NBM comparison across ${s.usStationResorts} US station resorts (${s.cachedGrids} cached grids; latest receipt ${s.latestReceivedAt ?? '—'}). ` +
      `Settled / upcoming hours: ${s.issuedHours} / ${s.futureHours}. ` +
      `Coverage (snowfall / precip / phase / wind): ${s.coverage.snowfallHours} / ${s.coverage.precipHours} / ${s.coverage.precipPhaseHours} / ${s.coverage.windHours} hours.`, '');
    if (p.hours > 0) {
      lines.push(`Paired temperature hours (n=${p.hours}, ${p.dates} dates) · NWS raw / NWS elev-adj / Open-Meteo model / Open-Meteo weather MAE (°C): ${[p.nwsRawMae, p.nwsAdjustedMae, p.openMeteoModelMae, p.openMeteoWeatherMae].map(fmt).join(' / ')}. ` +
        `NWS elev-adj vs model (better / worse / tied): ${p.adjustedBetter} / ${p.adjustedWorse} / ${p.adjustedTied}.`, '');
    } else if (s.matchedTempHours > 0) {
      lines.push(`Matched temperature hours (n=${s.matchedTempHours}, ${s.matchedDates} dates) · NWS raw / NWS elev-adj MAE (°C): ${fmt(s.nwsRawMae)} / ${fmt(s.nwsAdjustedMae)}.`, '');
    }
    const active = nws.resorts.filter(r => r.issuedHours > 0 || r.futureHours > 0 || r.matchedTempHours > 0);
    if (active.length) {
      lines.push('| Resort | Grid (elev m -> stn m) | Settled / upcoming | Matched temp | Paired n · NWS raw / adj / OM model / OM weather (°C) | Snow / phase / wind hrs |',
        '|---|---|---:|---:|---|---:|');
      for (const r of active) {
        const elev = `${r.gridId ?? '—'} (${r.gridElevationM ?? '—'} -> ${r.stationElevationM ?? '—'})`;
        const rp = r.paired;
        const pairedStr = rp.hours > 0
          ? `${rp.hours} · ${[rp.nwsRawMae, rp.nwsAdjustedMae, rp.openMeteoModelMae, rp.openMeteoWeatherMae].map(fmt).join(' / ')}`
          : r.matchedTempHours > 0 ? `0 · ${fmt(r.nwsRawMae)} / ${fmt(r.nwsAdjustedMae)} / — / —` : '—';
        lines.push(`| ${r.name} | ${elev} | ${r.issuedHours} / ${r.futureHours} | ${r.matchedTempHours} | ${pairedStr} | ${r.coverage.snowfallHours} / ${r.coverage.precipPhaseHours} / ${r.coverage.windHours} |`);
      }
      lines.push('');
    }
  } else if (nws?.status === 'unavailable') {
    lines.push('Regional NWS weather comparison unavailable.', '');
  }
  const eccc = nws?.canadaEccc;
  if (eccc?.summary && (eccc.summary.issuedHours > 0 || eccc.summary.futureHours > 0)) {
    const s = eccc.summary;
    const p = s.paired;
    const fmt = v => (Number.isFinite(v) ? v.toFixed(2) : '—');
    lines.push('### Canada BC weather shadow (ECCC)', '',
      `Private pre-target-hour ECCC citypage comparison across ${s.bcStationResorts} BC station resorts (${s.tempScoredResorts} with hourly temperature gauges; latest receipt ${s.latestReceivedAt ?? '—'}). ` +
      `Settled / upcoming hours: ${s.issuedHours} / ${s.futureHours}. ` +
      `Coverage (temp / LOP / phase / wind): ${s.coverage.tempHours} / ${s.coverage.lopHours} / ${s.coverage.precipPhaseHours} / ${s.coverage.windHours} hours.`, '');
    if (p.hours > 0) {
      lines.push(`Paired temperature hours (n=${p.hours}, ${p.dates} dates) · ECCC raw / ECCC elev-adj / Open-Meteo model / Open-Meteo weather MAE (°C): ${[p.ecccRawMae, p.ecccAdjustedMae, p.openMeteoModelMae, p.openMeteoWeatherMae].map(fmt).join(' / ')}. ` +
        `ECCC elev-adj vs model (better / worse / tied): ${p.adjustedBetter} / ${p.adjustedWorse} / ${p.adjustedTied}.`, '');
    } else if (s.matchedTempHours > 0) {
      lines.push(`Matched temperature hours (n=${s.matchedTempHours}, ${s.matchedDates} dates) · ECCC raw / ECCC elev-adj MAE (°C): ${fmt(s.ecccRawMae)} / ${fmt(s.ecccAdjustedMae)}.`, '');
    }
    const active = eccc.resorts.filter(r => r.issuedHours > 0 || r.futureHours > 0 || r.matchedTempHours > 0);
    if (active.length) {
      lines.push('| Resort | ECCC site (elev m -> stn m) | Settled / upcoming | Matched temp | Paired n · ECCC raw / adj / OM model / OM weather (°C) | LOP / phase / wind hrs |',
        '|---|---|---:|---:|---|---:|');
      for (const r of active) {
        const siteLabel = `${r.siteId} ${r.siteName} (${r.siteElevationM ?? '—'} -> ${r.stationElevationM ?? '—'})`;
        const rp = r.paired;
        const pairedStr = !r.stationHasTemperature
          ? 'Depth-only gauge'
          : rp.hours > 0
            ? `${rp.hours} · ${[rp.ecccRawMae, rp.ecccAdjustedMae, rp.openMeteoModelMae, rp.openMeteoWeatherMae].map(fmt).join(' / ')}`
            : r.matchedTempHours > 0 ? `0 · ${fmt(r.ecccRawMae)} / ${fmt(r.ecccAdjustedMae)} / — / —` : '—';
        lines.push(`| ${r.name} | ${siteLabel} | ${r.issuedHours} / ${r.futureHours} | ${r.stationHasTemperature ? r.matchedTempHours : '—'} | ${pairedStr} | ${r.coverage.lopHours} / ${r.coverage.precipPhaseHours} / ${r.coverage.windHours} |`);
      }
      lines.push('');
    }
  } else if (eccc?.status === 'unavailable') {
    lines.push('Regional ECCC weather comparison unavailable.', '');
  }
  const jma = nws?.japanJma;
  if (jma?.summary && (jma.summary.settledTempTargets > 0 || jma.summary.upcomingTempTargets > 0 || jma.summary.coverage.pop6hTargets > 0)) {
    const s = jma.summary;
    const fmt = v => (Number.isFinite(v) ? v.toFixed(2) : '—');
    lines.push('### Japan weather shadow (JMA)', '',
      `Private pre-target JMA native daily min/max, 6h PoP, and weather-code comparison across ${s.jpStationResorts} JMA station resorts (latest receipt ${s.latestReceivedAt ?? '—'}). ` +
      `Settled / upcoming daily temp targets: ${s.settledTempTargets} / ${s.upcomingTempTargets} (requires >= ${s.minObsHoursPerDay} observed JST hours/day). ` +
      `Coverage (daily min / daily max / 6h PoP / weather code): ${s.coverage.dailyMinTargets} / ${s.coverage.dailyMaxTargets} / ${s.coverage.pop6hTargets} / ${s.coverage.weatherCodeTargets}.`, '');
    if (s.dailyMax.matchedDays > 0 || s.dailyMin.matchedDays > 0) {
      lines.push(`Daily max (n=${s.dailyMax.matchedDays}) · JMA raw / elev-adj MAE (°C): ${fmt(s.dailyMax.jmaRawMae)} / ${fmt(s.dailyMax.jmaAdjustedMae)}` +
        (s.dailyMax.paired.days > 0 ? ` · paired vs Open-Meteo 08–16 JST (n=${s.dailyMax.paired.days}): ${[s.dailyMax.paired.jmaRawMae, s.dailyMax.paired.jmaAdjustedMae, s.dailyMax.paired.openMeteoModelMae, s.dailyMax.paired.openMeteoWeatherMae].map(fmt).join(' / ')}.` : '.') +
        ` Daily min (n=${s.dailyMin.matchedDays}) · JMA raw / elev-adj MAE (°C): ${fmt(s.dailyMin.jmaRawMae)} / ${fmt(s.dailyMin.jmaAdjustedMae)}.`, '');
    }
    const active = jma.resorts.filter(r => r.settledTempTargets > 0 || r.upcomingTempTargets > 0 || r.coverage.pop6hTargets > 0);
    if (active.length) {
      lines.push('| Resort | JMA point (elev m -> stn m) | Settled / upcoming temp | Daily max n · JMA raw / adj / OM model (°C) | Daily min n · JMA raw / adj (°C) | 6h PoP / wx targets |',
        '|---|---|---:|---|---|---:|');
      for (const r of active) {
        const ptLabel = `${r.officeCode}/${r.tempAreaCode} ${r.tempAreaName} (${r.forecastStationElevationM ?? '—'} -> ${r.stationElevationM ?? '—'})`;
        const maxStr = r.dailyMax.matchedDays > 0
          ? `${r.dailyMax.matchedDays} · ${fmt(r.dailyMax.jmaRawMae)} / ${fmt(r.dailyMax.jmaAdjustedMae)} / ${fmt(r.dailyMax.paired.openMeteoModelMae)}`
          : '—';
        const minStr = r.dailyMin.matchedDays > 0
          ? `${r.dailyMin.matchedDays} · ${fmt(r.dailyMin.jmaRawMae)} / ${fmt(r.dailyMin.jmaAdjustedMae)}`
          : '—';
        lines.push(`| ${r.name} | ${ptLabel} | ${r.settledTempTargets} / ${r.upcomingTempTargets} | ${maxStr} | ${minStr} | ${r.coverage.pop6hTargets} / ${r.coverage.weatherCodeTargets} |`);
      }
      lines.push('');
    }
  } else if (jma?.status === 'unavailable') {
    lines.push('Regional JMA weather comparison unavailable.', '');
  }
  lines.push('## Learning from skier reports', '');
  if (learning) {
    if (learning.batch) lines.push(`Daily batch through ${learning.batch.throughSkiDate} · ${learning.batch.newReports} newly included reports.`, '');
    lines.push(`Calibration v${learning.activeVersion} · evaluated ${learning.assessedAt}. ${learning.reason}`, '',
      `${learning.received} firsthand reports received. ${learning.usableTrailHours} distinct trail-hours have a majority observation and usable pre-ride inputs.`, '',
      '| Sample | Trail-hours | Ski dates | Surface categories |', '|---|---:|---:|---:|');
    for (const [key, label] of [['fit','Fitting'], ['laterDates','Later dates'], ['heldOutResort',SIMULATOR_REGISTRY[learning.holdoutResort]?.name ?? learning.holdoutResort]]) {
      const part = learning.splits[key];
      if (part) lines.push(`| ${label} | ${part.hours} / ${part.requiredHours} | ${part.dates} / ${part.requiredDates} | ${part.categories.length} / ${part.requiredCategories} |`);
    }
    if (learning.candidateId) lines.push('', 'Candidate for review · `' + learning.candidateId + '`');
  } else lines.push('A current feedback evaluation is unavailable.');
  lines.push('');
  return lines.join('\n');
}
