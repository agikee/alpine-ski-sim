import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import { resortClock, SURFACES } from '../sim/trailReports.ts';
import type { ResortProfile } from '../sim/types.ts';
import { IS_HEAVENLY_BETA, trailReportingAvailable } from '../deployment.ts';
import { ReportSignIn } from './ReportSignIn.ts';

export const trailReportMarkup = `
  <details id="trail-report" class="plan-explanation">
    <summary>Report trail conditions</summary>
    <form>
      <p>Skied <strong data-report-resort></strong> in person? Share the snow you found so we can check the forecast.${IS_HEAVENLY_BETA ? ' You’ll also need your beta invite code.' : ''}</p>
      <div class="report-account">
        <p data-google-message aria-live="polite">Sign in with a verified Google account to share a report.</p>
        <button type="button" class="hud-btn" data-google-button hidden>Sign in with Google</button>
        <button type="button" class="hud-btn" data-google-retry hidden>Retry sign-in</button>
        <button type="button" class="hud-btn" data-google-signout hidden>Sign out</button>
      </div>
      <fieldset class="report-fields" hidden disabled>
        <label>Trail<select name="trail" required></select></label>
        <div class="report-when">
          <label>Date skied<input type="date" name="date" required></label>
          <label>Hour at resort<select name="hour" required></select></label>
        </div>
        <label>Snow you found<select name="surface" required>
          <option value="">Choose a surface</option>
          ${Object.entries(SURFACES).map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}
        </select></label>
        ${IS_HEAVENLY_BETA ? '<label>Beta invite code<input name="invite" type="password" required minlength="16" maxlength="16" autocomplete="off" spellcheck="false"></label>' : ''}
        <button class="hud-btn" type="submit">Share my report</button>
      </fieldset>
      <p role="status" aria-live="polite"></p>
    </form>
  </details>`;

export class TrailReportForm {
  private resort?: ResortProfile;
  private generation = 0;
  private readonly signIn: ReportSignIn;
  private readonly form: HTMLFormElement;
  private readonly fields: HTMLFieldSetElement;
  private readonly date: HTMLInputElement;
  private readonly hour: HTMLSelectElement;
  private readonly trail: HTMLSelectElement;
  private readonly surface: HTMLSelectElement;
  private readonly status: HTMLElement;

  constructor(private panel: HTMLDetailsElement) {
    this.form = panel.querySelector('form')!;
    this.fields = panel.querySelector('fieldset')!;
    this.date = this.form.elements.namedItem('date') as HTMLInputElement;
    this.hour = this.form.elements.namedItem('hour') as HTMLSelectElement;
    this.trail = this.form.elements.namedItem('trail') as HTMLSelectElement;
    this.surface = this.form.elements.namedItem('surface') as HTMLSelectElement;
    this.status = panel.querySelector('[role=status]')!;
    this.signIn = new ReportSignIn(panel, () => {
      this.generation++;
      this.fields.hidden = this.fields.disabled = !this.signIn.authenticated;
      this.status.textContent = '';
    });
    this.date.addEventListener('input', () => this.setHours());
    this.form.addEventListener('input', () => { this.status.textContent = ''; });
    this.panel.addEventListener('toggle', () => {
      if (this.panel.open && !this.panel.hidden) { this.setHours(); void this.signIn.prepare(); }
    });
    this.form.addEventListener('submit', (event) => { event.preventDefault(); void this.send(); });
  }

  setResort(resort: ResortProfile, sector: ResortSectorTerrain) {
    if (this.resort?.id === resort.id) return;
    this.generation++;
    this.resort = resort;
    this.panel.open = false;
    this.panel.hidden = !trailReportingAvailable(resort.id);
    this.fields.hidden = this.fields.disabled = !this.signIn.authenticated;
    this.status.textContent = '';
    this.panel.querySelector('[data-report-resort]')!.textContent = resort.name;
    this.trail.replaceChildren(new Option('Choose a trail', ''),
      ...sector.trailSummaries.map((item) => new Option(item.name, item.id)));
    this.date.value = resortClock(resort.regionId).date;
    this.surface.value = '';
    this.hour.replaceChildren();
    this.setHours();
  }

  resume(hash: string) {
    this.signIn.resume(hash);
    this.panel.open = true;
    this.panel.querySelector('summary')?.focus();
  }

  private setHours() {
    if (!this.resort) return;
    const local = resortClock(this.resort.regionId);
    this.date.max = local.date;
    const previous = this.hour.value;
    const options = [new Option('Choose an hour', '')];
    for (let hour = 8; hour < 16; hour++) {
      const option = new Option(`${hour.toString().padStart(2, '0')}:00–${String(hour + 1).padStart(2, '0')}:00`, String(hour));
      option.disabled = this.date.value === local.date && hour > local.hour;
      options.push(option);
    }
    this.hour.replaceChildren(...options);
    if (options.some((option) => option.value === previous && !option.disabled)) this.hour.value = previous;
  }

  private async send() {
    if (!this.resort || this.panel.hidden || this.fields.disabled || !this.form.reportValidity()) return;
    if (!this.signIn.authenticated) return this.signIn.clear('Sign in again to share your report.');
    const generation = this.generation;
    const { id: resortId } = this.resort;
    const date = this.date.value, hour = Number(this.hour.value), trail = this.trail.value, surface = this.surface.value;
    const invite = (this.form.elements.namedItem('invite') as HTMLInputElement | null)?.value.trim();
    this.fields.disabled = true;
    this.status.textContent = 'Sending your report…';
    try {
      const response = await fetch('/api/trail-reports', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json',
          ...(invite ? { 'X-Heavenly-Invite': invite } : {}) },
        body: JSON.stringify({ resortId, trail, date, hour, surface }), signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (generation !== this.generation) return;
      if (response.status === 401 || result.code === 'email_unverified') return this.signIn.clear(result.error || 'Sign in again.');
      if (!response.ok || result.received !== true) throw new Error('unconfirmed', { cause: result.error });
      this.status.textContent = 'Report received. Thanks for sharing what you skied.';
      this.surface.value = '';
    } catch (error) {
      if (generation === this.generation) this.status.textContent = error instanceof Error && typeof error.cause === 'string'
        ? error.cause : 'Delivery could not be confirmed. Your selections are here to retry.';
    } finally {
      if (generation === this.generation) this.fields.disabled = false;
    }
  }
}
