import { PILOT_RESORT, OPERATIONS_SOURCE, type OperationsObservation } from '../sim/forecastTrust.ts';
import { SURFACES, type ReportedSurface } from '../sim/trailReports.ts';
import type { TrailSummary } from '../sim/ResortSectorTerrain.ts';

interface Score {
  misses: number; assessed: number; good: number; closed: number; operationsChecked: number;
  firmOrWet: number; surfaceChecked: number;
}
interface Bucket { model: Score; baseline: Score; reported: number; surfaceMatches: number; baselineMatches: number }
type Edition = 'evening' | 'morning';
interface PilotData {
  resortId: string;
  operations?: OperationsObservation;
  editions: Record<Edition, Record<'all' | 'storm' | 'freezeThaw', Bucket>>;
  snapshots: Partial<Record<Edition, { date: string; issuedAt: string; hours: { hour: number; trail: string; surface: ReportedSurface; good: boolean }[] }>>;
}
export const pilotMarkup = `<details class="forecast-pilot" id="forecast-pilot" hidden>
  <summary>Heavenly day-plan accuracy</summary>
  <div id="pilot-evidence"></div>
  <a href="${OPERATIONS_SOURCE}" target="_blank" rel="noopener noreferrer">Official lift and trail status ↗</a>
</details>`;

export class ForecastPilot {
  data?: PilotData;
  private request?: Promise<void>;
  private checkedAt = 0;

  refresh(onChange: () => void) {
    if (this.request || Date.now() - this.checkedAt < 5 * 60_000) return;
    this.checkedAt = Date.now();
    this.request = fetch('/api/forecast-pilot', { signal: AbortSignal.timeout(8000) })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json() as PilotData;
        if (data.resortId !== PILOT_RESORT || !data.editions?.morning?.all || !data.editions?.evening?.all) throw new Error();
        this.data = data;
      })
      .catch(() => { this.data = undefined; })
      .finally(() => { this.request = undefined; onChange(); });
  }

  render(root: HTMLElement, trails: readonly TrailSummary[]) {
    const body = root.querySelector<HTMLElement>('#pilot-evidence')!;
    body.replaceChildren();
    const line = (text: string) => { const p = document.createElement('p'); p.textContent = text; body.append(p); };
    if (!this.data) { line('Pilot results are currently unavailable.'); return; }
    line('Experimental · Canyon Express sector, frontside carver on intermediate or easier runs. A favorable pick counts as a miss if riders report firm, icy or wet snow, or the resort reports a closure.');
    for (const edition of ['evening', 'morning'] as const) {
      const title = document.createElement('h4');
      title.textContent = edition === 'evening' ? 'Evening before' : 'Before first chair';
      body.append(title);
      const { all, storm, freezeThaw } = this.data.editions[edition];
      if (!all.model.assessed && !all.baseline.assessed) line(`Awaiting verified outcomes · ${all.model.good} favorable picks, ${all.reported} matched surface reports.`);
      else {
        const rate = (s: Score) => s.assessed ? `${s.misses}/${s.assessed} (${Math.round(100 * s.misses / s.assessed)}%)` : 'no checked picks';
        line(`Misses · model ${rate(all.model)} · simple rule ${rate(all.baseline)}.`);
        line(`Forecast storm misses · model ${rate(storm.model)} · simple rule ${rate(storm.baseline)}.`);
        line(`Forecast freeze-thaw misses · model ${rate(freezeThaw.model)} · simple rule ${rate(freezeThaw.baseline)}.`);
      }
      if (all.model.surfaceChecked) line(`Firm, icy or wet reports · ${all.model.firmOrWet}/${all.model.surfaceChecked} checked favorable picks.`);
      if (all.model.operationsChecked) line(`Resort closures · ${all.model.closed}/${all.model.operationsChecked} favorable picks with known status.`);
      if (all.reported) line(`Surface matches · model ${all.surfaceMatches}/${all.reported} · simple rule ${all.baselineMatches}/${all.reported}.`);
      const saved = this.data.snapshots[edition];
      if (!saved) continue;
      const issue = new Date(saved.issuedAt).toLocaleString(undefined, { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      line(`Saved ${issue} resort time for ${saved.date}.`);
      if (!saved.hours.length) line('No eligible laps in this forecast.');
      for (const pick of saved.hours) {
        const trail = trails.find(t => t.id === pick.trail);
        if (trail) line(`${String(pick.hour).padStart(2, '0')}:00 · ${trail.name} · ${SURFACES[pick.surface]}${pick.good ? ' · favorable' : ''}`);
      }
    }
  }
}
