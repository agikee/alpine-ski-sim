import { createHash } from 'node:crypto';
import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { historicalReportTrail, resortClock, SURFACES } from '../src/sim/trailReports.ts';
import { openFeedbackStore, queryFeedback } from './feedback-store.mjs';
import { googleReportAuth, isReportAuthPath } from './report-auth.mjs';

export const reportPath = '/api/trail-reports';

export function reporterVoteId(subject, report) {
  const slot = [subject, report?.resortId, report?.trail, report?.date, report?.hour];
  const hex = createHash('sha256').update(JSON.stringify(slot)).digest('hex').slice(0, 32);
  return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

export async function receiveReport(db, report, now = new Date()) {
  const { id, resortId, trail, date, hour, surface } = report ?? {};
  const resort = Object.hasOwn(SIMULATOR_REGISTRY, resortId) && SIMULATOR_REGISTRY[resortId];
  if (!resort || typeof trail !== 'string' || typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
      typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || !Number.isInteger(hour) || hour < 8 || hour >= 16 ||
      typeof surface !== 'string' || !Object.hasOwn(SURFACES, surface)) return { status: 400, error: 'Check the report fields.' };
  const local = resortClock(resort.regionId, now);
  if (date > local.date || (date === local.date && hour > local.hour)) return { status: 400, error: 'Choose a time you have already skied.' };
  const sector = await loadBakedSectorSpec(resortId);
  if (!sector.trails.some((item) => item.id === trail) && !historicalReportTrail(resortId, trail)) return { status: 400, error: 'Choose a trail at this resort.' };
  const values = [id, resortId, trail, date, hour, surface];
  const inserted = await queryFeedback(db, 'INSERT INTO reports VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING id', ...values);
  if (inserted.length) return { status: 201, received: true };
  const same = await queryFeedback(db, 'SELECT 1 FROM reports WHERE id=? AND resort=? AND trail=? AND date=? AND hour=? AND surface=?', ...values);
  return same.length ? { status: 200, received: true } : { status: 409, error: 'You already shared a different surface for this trail and hour.' };
}

export function feedbackMiddleware(getDb = openFeedbackStore, auth = googleReportAuth()) {
  let db;
  return async (req, res, next) => {
    const path = req.url?.split('?')[0];
    if (isReportAuthPath(path)) return auth.handle(req, res);
    if (path !== reportPath) return next();
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    if (req.method !== 'POST') return reply(405, { error: 'Submit reports with POST.' });
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415, { error: 'Expected a JSON report.' });
    const identity = await auth.identity(req);
    if (identity.status !== 200) return reply(identity.status, { error: identity.error, code: identity.code });
    let body = '';
    try {
      for await (const chunk of req) {
        if (Buffer.byteLength(body) + chunk.length > 2048) return reply(413, { error: 'Report too large.' });
        body += chunk;
      }
      let report;
      try { report = JSON.parse(body); } catch { return reply(400, { error: 'Invalid report.' }); }
      db ??= Promise.resolve().then(getDb).catch(error => {
        db = undefined;
        throw error;
      });
      const { status, ...data } = await receiveReport(await db, { ...report, id: reporterVoteId(identity.subject, report) });
      return reply(status, data);
    } catch (error) {
      console.error('Trail feedback storage unavailable', error.message);
      return reply(503, { error: 'Reports are temporarily unavailable. Please try again.' });
    }
  };
}
