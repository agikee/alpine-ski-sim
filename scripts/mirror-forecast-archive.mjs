import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { memoryForecastStore, mirrorForecastArchive } from '../server/forecast-archive.mjs';
import { forecastDirectory } from '../server/published-files.mjs';

const { values } = parseArgs({
  options: { source: { type: 'string' }, cloud: { type: 'boolean' }, 'verify-retry': { type: 'boolean' } },
});
const root = resolve(values.source ?? forecastDirectory());
let store;
try {
  if (values.cloud) {
    if (values['verify-retry']) throw new Error('Use --verify-retry on a local snapshot.');
    const { r2ForecastStore } = await import('../server/r2-forecast-store.mjs');
    store = r2ForecastStore();
  } else {
    store = memoryForecastStore();
  }
  const result = await mirrorForecastArchive(root, store, values.cloud ? { limit: 100 } : {});
  if (!result.verifiedEditions) throw new Error('No modeled-resort forecast editions found.');
  const savedPercent = 100 * (1 - result.compressedBytes / result.rawBytes);
  let retry;
  if (values['verify-retry']) {
    retry = await mirrorForecastArchive(root, store);
    if (retry.putAttempts !== 0 || retry.verifiedEditions !== result.verifiedEditions ||
        retry.latestVerified !== result.latestVerified) {
      throw new Error('Replay changed on retry. Use a fixed snapshot of the forecast directory.');
    }
  }
  console.log(JSON.stringify({ target: values.cloud ? 'R2 smoke test' : 'local replay',
    ...result, savedPercent, retry }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  store?.close?.();
}
