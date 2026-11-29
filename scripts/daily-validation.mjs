import { refreshDailyReport } from '../server/mac-validation-run.mjs';

try { console.log(JSON.stringify(await refreshDailyReport(), null, 2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
