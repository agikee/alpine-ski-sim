import { refreshPublications } from '../server/publish-forecasts.mjs';

try { await refreshPublications(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
