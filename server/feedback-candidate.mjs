import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { feedbackDirectory } from './feedback-store.mjs';
import { featureNames, trainCalibration } from './train-feedback.mjs';
import { FORECAST_ENGINE_VERSION } from '../src/sim/forecastTrust.ts';

export const candidateDirectory = join(feedbackDirectory, 'validation', 'feedback-candidates');

export function calibrationCandidate(active, result, examples) {
  // Only consensus and as-issued features enter this snapshot. Never copy vote IDs or credentials.
  const evidence = examples.map(row => ({
    resort: row.resort, trail: row.trail, date: row.date, hour: row.hour, capturedAt: row.capturedAt,
    votes: row.votes, totalVotes: row.totalVotes, surface: row.surface, issuedSurface: row.issuedSurface,
    baseline: row.baseline, version: row.version, revision: row.revision,
    inputs: Object.fromEntries(featureNames.map(name => [name, row.inputs[name]])),
  }));
  const bytes = JSON.stringify({ schema: 1, engine: FORECAST_ENGINE_VERSION, parent: active, evaluation: result, evidence },
    (_, value) => value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  const id = createHash('sha256').update(bytes).digest('hex');
  return { id, bytes };
}

export async function readCandidate(dir, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Supply the full calibration candidate ID.');
  const bytes = await readFile(join(dir, id + '.json'));
  if (createHash('sha256').update(bytes).digest('hex') !== id) throw new Error('The saved calibration candidate failed its integrity check.');
  return JSON.parse(bytes);
}

export async function replayCandidate(dir, id) {
  const snapshot = await readCandidate(dir, id);
  if (snapshot.schema !== 1 || snapshot.engine !== FORECAST_ENGINE_VERSION) throw new Error('Replay this candidate with its recorded engine version.');
  const result = trainCalibration(snapshot.evidence, snapshot.parent, snapshot.evaluation.holdoutResort);
  if (!result.eligible || !isDeepStrictEqual(result, snapshot.evaluation)) throw new Error('The saved evaluation could not be reproduced by this trainer.');
  return { candidateId: id, parent: snapshot.parent, parentVersion: snapshot.parent.version, trailHours: snapshot.evidence.length, ...result };
}

export async function saveCandidate(dir, { id, bytes }) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, id + '.json');
  const temp = join(dir, randomUUID() + '.tmp');
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    try { await link(temp, file); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (await readFile(file, 'utf8') !== bytes) throw new Error('The saved calibration candidate failed its integrity check.');
    }
  } finally { await rm(temp, { force: true }); }
}
