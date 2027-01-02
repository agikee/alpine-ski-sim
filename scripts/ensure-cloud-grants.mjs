import { openConfiguredFeedbackStore } from '../server/feedback-store.mjs';
import { ensureCalibrationPromotionsTable } from '../server/cloud-calibration.mjs';
import { ensureStationBiasTable } from '../server/station-bias-calibration.mjs';

const ROLE = process.env.ALPINE_CLOUD_ROLE || 'alpine_heavenly_beta';
if (!/^[a-z][a-z0-9_]{0,62}$/.test(ROLE)) throw new Error('Invalid Postgres role name.');

const db = await openConfiguredFeedbackStore(process.env, { initialize: false });
try {
  if (typeof db.query !== 'function') {
    throw new Error('ensure-cloud-grants requires a Postgres feedback store connection.');
  }
  await ensureCalibrationPromotionsTable(db);
  await ensureStationBiasTable(db);

  // Least-privilege grants for Vercel serverless readers & autonomous crons (no DELETE/TRUNCATE/DDL).
  const statements = [
    `GRANT SELECT, INSERT, UPDATE ON public_mapped_forecasts TO ${ROLE}`,
    `GRANT SELECT, INSERT, UPDATE ON evaluation TO ${ROLE}`,
    `GRANT SELECT, INSERT ON station_observations TO ${ROLE}`,
    `GRANT SELECT, INSERT ON station_bias_calibrations TO ${ROLE}`,
    `GRANT SELECT, INSERT ON calibration_promotions TO ${ROLE}`,
  ];
  for (const sql of statements) {
    await db.query(sql);
  }
  const { rows } = await db.query(
    `SELECT table_name, array_agg(privilege_type ORDER BY privilege_type) AS privs
     FROM information_schema.role_table_grants
     WHERE table_schema = current_schema() AND grantee = $1
     GROUP BY table_name
     ORDER BY table_name`,
    [ROLE],
  );
  console.log(JSON.stringify({ ok: true, role: ROLE, grants: rows }, null, 2));
} finally {
  await db.close();
}
