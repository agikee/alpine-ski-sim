import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function scheduleFeedbackMaintenance() {
  if (process.env.ALPINE_SCHEDULE === '0') return () => {};
  const stopFeedback = schedule('../scripts/feedback.mjs', ['maintain'], 30);
  const stopPublisher = schedule('../scripts/publish-forecasts.mjs', [], 15);
  return () => { stopFeedback(); stopPublisher(); };
}

function schedule(path, args, minutes) {
  const script = fileURLToPath(new URL(path, import.meta.url));
  let worker;
  function run() {
    if (worker) return;
    worker = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
    worker.once('error', (error) => console.error('Feedback maintenance unavailable.', error.message));
    worker.once('close', () => { worker = undefined; });
  }
  run();
  const timer = setInterval(run, minutes * 60 * 1000);
  timer.unref();
  return () => { clearInterval(timer); worker?.kill(); };
}
