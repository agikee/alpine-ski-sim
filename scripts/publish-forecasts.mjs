import { refreshPublications } from '../server/publish-forecasts.mjs';

import { openJournal } from '../server/opening-journal.mjs';

let journal;
try { journal = openJournal(); }
catch (error) { console.error('Opening journal unavailable:', error.message); process.exitCode = 1; }
try { await refreshPublications(undefined, journal); }
catch (error) { console.error(error.message); process.exitCode = 1; }
finally { journal?.close(); }
