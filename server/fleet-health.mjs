import { gunzipSync } from 'node:zlib';
import publicResorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };
import { publicForecastMaxAge } from '../src/sim/publicForecastCadence.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { queryFeedback } from './feedback-store.mjs';

export const DEFAULT_CLOUD_BATCH_SIZE = 6;
const PROACTIVE_REFRESH_RATIO = 0.72;

export async function inspectPublicMappedFleet(db, now = new Date(), resortIds = publicResorts) {
  const nowMs = now.getTime();
  const latestByResort = new Map();

  if (db) {
    try {
      const rows = db.prepare
        ? await queryFeedback(
            db,
            `SELECT p.resort, p.revision, p.fetched_at, p.payload
             FROM public_mapped_forecasts p
             INNER JOIN (
               SELECT resort, MAX(fetched_at) AS max_fetched_at
               FROM public_mapped_forecasts
               GROUP BY resort
             ) m ON m.resort = p.resort AND m.max_fetched_at = p.fetched_at`,
          )
        : await queryFeedback(
            db,
            `SELECT DISTINCT ON (resort) resort, revision, fetched_at, payload
             FROM public_mapped_forecasts
             ORDER BY resort, fetched_at DESC`,
          );
      for (const row of rows) {
        let parsed = null;
        try {
          const buf = Buffer.isBuffer(row.payload) ? row.payload : Buffer.from(row.payload);
          parsed = JSON.parse(gunzipSync(buf).toString('utf8'));
        } catch {
          parsed = null;
        }
        latestByResort.set(row.resort, {
          revision: row.revision,
          fetchedAtMs: Number(row.fetched_at),
          hasTomorrow: Boolean(parsed?.tomorrow?.hourlySlots?.length),
          forecastDate: parsed?.forecastDate ?? null,
          model: parsed?.publication?.model ?? null,
          prior: parsed,
        });
      }
    } catch (error) {
      const msg = String(error?.message ?? '');
      if (error?.code !== '42P01' && !msg.includes('no such table') && !msg.includes('does not exist')) {
        throw error;
      }
    }
  }

  return resortIds.map((id) => {
    const profile = getResortProfile(id);
    const local = resortClock(profile.regionId, now);
    const maxAgeMs = publicForecastMaxAge(id, 60 * 60_000, profile.regionId, local.hour);
    const entry = latestByResort.get(id);
    if (!entry) {
      return {
        id,
        profile,
        state: 'missing',
        ageMs: Infinity,
        ageMin: null,
        maxAgeMs,
        overdueRatio: Infinity,
        hasTomorrow: false,
        forecastDate: null,
        revision: null,
        model: null,
        prior: null,
        priorityTier: 0,
      };
    }
    const ageMs = Math.max(0, nowMs - entry.fetchedAtMs);
    const overdueRatio = maxAgeMs > 0 ? ageMs / maxAgeMs : 0;
    const stale = ageMs >= maxAgeMs;
    const dueSoon = ageMs >= maxAgeMs * PROACTIVE_REFRESH_RATIO;
    const state = stale ? 'stale' : !entry.hasTomorrow ? 'needs-tomorrow' : 'fresh';
    const priorityTier = !entry.hasTomorrow ? 1 : stale ? 2 : dueSoon ? 3 : 4;
    return {
      id,
      profile,
      state,
      ageMs,
      ageMin: Math.round(ageMs / 60_000),
      maxAgeMs,
      overdueRatio,
      hasTomorrow: entry.hasTomorrow,
      forecastDate: entry.forecastDate,
      revision: entry.revision,
      model: entry.model,
      prior: entry.prior,
      priorityTier,
    };
  });
}

export function selectCloudRefreshBatch(statuses, batchSize = DEFAULT_CLOUD_BATCH_SIZE) {
  return statuses
    .filter((item) => item.priorityTier <= 3)
    .sort((a, b) => {
      if (a.priorityTier !== b.priorityTier) return a.priorityTier - b.priorityTier;
      if (b.overdueRatio !== a.overdueRatio) return b.overdueRatio - a.overdueRatio;
      return b.ageMs - a.ageMs;
    })
    .slice(0, Math.max(1, batchSize));
}
