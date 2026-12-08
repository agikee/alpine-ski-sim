import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { feedbackBatchWindow } from './feedback-batch-clock.mjs';
import { PUBLIC_FORECAST_REFRESH_MINUTES } from '../src/sim/publicForecastCadence.ts';

// Hourly local polling keeps Mac Open-Meteo usage comfortably below 9,000 weighted units/day
// (accounting for Open-Meteo's ~3x multi-variable weighting) while preserving every daytime
// hourly capture for all 55 scheduled resorts and 30-min public Bruson/Grouse publishing.
export const LOCAL_FORECAST_PUBLISHER_MINUTES = 60;

export function scheduleFeedbackMaintenance() {
  if (process.env.ALPINE_SCHEDULE === '0') return () => {};
  // The daily worker checks for catch-up on startup, then waits for the next Pacific cutoff.
  const stopDailyBatch = schedule('../scripts/feedback.mjs', ['pipeline','--summary']);
  const stopStations = schedule('../scripts/feedback.mjs', ['maintain'], 30);
  const stopPublisher = schedule('../scripts/publish-forecasts.mjs', [], LOCAL_FORECAST_PUBLISHER_MINUTES);
  const stopMapped = process.env.ALPINE_R2_OFFLOAD === '1'
    ? schedule('../scripts/publish-public-mapped.mjs', [], PUBLIC_FORECAST_REFRESH_MINUTES)
    : undefined;
  const stopArchive = process.env.ALPINE_R2_OFFLOAD === '1'
    ? schedule('../scripts/mirror-forecast-archive.mjs', ['--cloud', '--backfill', '--offload'], 60)
    : undefined;
  return () => { stopDailyBatch(); stopStations(); stopPublisher(); stopMapped?.(); stopArchive?.(); };
}

function schedule(path, args, minutes) {
  const script = fileURLToPath(new URL(path, import.meta.url));
  let worker, timer, stopped = false;
  function run() {
    if (worker || stopped) return;
    const started = minutes ? null : feedbackBatchWindow();
    worker = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
    worker.once('error', (error) => console.error('Feedback maintenance unavailable.', error.message));
    worker.once('close', code => {
      worker = undefined;
      if (minutes || stopped) return;
      const now = new Date(), window = feedbackBatchWindow(now);
      let delay = Math.max(0, window.nextAt - now.getTime());
      if (window.throughSkiDate !== started.throughSkiDate) delay = 0;
      if (code !== 0) delay = Math.min(delay, 15 * 60_000);
      timer = setTimeout(run, delay);
      timer.unref();
    });
  }
  run();
  if (minutes) {
    timer = setInterval(run, minutes * 60 * 1000);
    timer.unref();
  }
  return () => { stopped = true; clearTimeout(timer); worker?.kill(); };
}
