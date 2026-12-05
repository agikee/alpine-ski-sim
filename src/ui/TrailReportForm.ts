import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import { historicalReportTrail, resortClock, SURFACES } from '../sim/trailReports.ts';
import type { ResortProfile } from '../sim/types.ts';
import { IS_HEAVENLY_BETA, trailReportingAvailable } from '../deployment.ts';
import { ReportSignIn } from './ReportSignIn.ts';

export const trailReportMarkup = `
  <details id="trail-report" class="plan-explanation">
    <summary>Report snow</summary>
    <form>
      <p><strong data-report-resort></strong></p>
      <fieldset class="report-fields">
        <div class="report-context"><span data-context></span><button type="button" data-change>Change</button></div>
        <div data-observation>
          <label>Trail<select name="trail" required></select></label>
          <div class="report-when">
            <label>Date skied<input type="date" name="date" required></label>
            <label>Hour at resort<select name="hour" required></select></label>
          </div>
        </div>
        <fieldset class="report-surfaces"><legend>What snow did you ski?</legend>
          ${Object.entries(SURFACES).map(([id, label]) => `<label><input type="radio" name="surface" value="${id}" required>${label}</label>`).join('')}
        </fieldset>
        ${IS_HEAVENLY_BETA ? '<label>Field trial invite code<input name="invite" type="password" required minlength="16" maxlength="16" autocomplete="off" spellcheck="false"></label>' : ''}
      </fieldset>
      <div class="report-account">
        <span data-google-message aria-live="polite"></span>
        <button type="button" class="hud-btn" data-google-button hidden>Sign in with Google</button>
        <button type="button" class="hud-btn" data-google-retry hidden>Retry sign-in</button>
        <button type="button" class="hud-btn" data-google-signout hidden>Sign out</button>
      </div>
      <button class="hud-btn" type="submit" disabled>Send</button>
      <p role="status" aria-live="polite"></p>
    </form>
  </details>`;

interface Draft { trail: string; date: string; hour: string; surface: string }
export class TrailReportForm {
  private resort?: ResortProfile;
  private generation = 0;
  private readonly signIn: ReportSignIn;
  private readonly form: HTMLFormElement;
  private readonly fields: HTMLFieldSetElement;
  private readonly date: HTMLInputElement;
  private readonly hour: HTMLSelectElement;
  private readonly trail: HTMLSelectElement;
  private readonly status: HTMLElement;
  private readonly submit: HTMLButtonElement;
  private readonly observation: HTMLElement;
  private readonly context: HTMLElement;
  private busy = false;

  constructor(private panel: HTMLDetailsElement) {
    this.form = panel.querySelector('form')!;
    this.fields = panel.querySelector('.report-fields')!;
    this.date = this.form.elements.namedItem('date') as HTMLInputElement;
    this.hour = this.form.elements.namedItem('hour') as HTMLSelectElement;
    this.trail = this.form.elements.namedItem('trail') as HTMLSelectElement;
    this.status = panel.querySelector('[role=status]')!;
    this.submit = panel.querySelector('[type=submit]')!;
    this.observation = panel.querySelector('[data-observation]')!;
    this.context = panel.querySelector('[data-context]')!;
    this.signIn = new ReportSignIn(panel, () => this.sync());
    panel.querySelector<HTMLButtonElement>('[data-change]')!.onclick = () => {
      this.observation.hidden = !this.observation.hidden && this.validContext();
      if (!this.observation.hidden) this.trail.focus();
    };
    panel.querySelector('[data-google-button]')!.addEventListener('click', () => this.saveDraft(), { capture:true });
    this.form.addEventListener('input', e => {
      if (e.target === this.date) this.setHours('');
      this.setStatus('');
      this.saveDraft();
      this.sync();
    });
    this.panel.addEventListener('toggle', () => {
      if (this.panel.open && !this.panel.hidden) {
        this.setHours(this.hour.value);
        this.sync();
        void this.signIn.prepare();
      }
    });
    this.form.addEventListener('submit', e => { e.preventDefault(); void this.send(); });
  }

  setResort(resort: ResortProfile, sector: ResortSectorTerrain) {
    if (this.resort?.id === resort.id) return;
    this.generation++;
    this.busy = false;
    this.resort = resort;
    this.panel.open = false;
    this.panel.hidden = !trailReportingAvailable(resort.id);
    this.form.reset();
    this.setStatus('');
    this.panel.querySelector('[data-report-resort]')!.textContent = resort.name;
    this.trail.replaceChildren(new Option('Choose a trail', ''), ...sector.trailSummaries.map(t => new Option(t.name,t.id)));
    this.restore();
  }

  open(trailId?: string) {
    if (!this.resort || this.panel.hidden) return;
    this.restore();
    if (trailId && Array.from(this.trail.options).some(o => o.value === trailId)) this.trail.value = trailId;
    this.observation.hidden = this.validContext();
    this.sync();
    this.panel.open = true;
    this.panel.scrollIntoView({block:'nearest'});
    this.panel.querySelector<HTMLElement>('summary')?.focus({preventScroll:true});
  }
  resume(hash: string) { this.signIn.resume(hash); this.open(); }

  private validContext() { return !!this.trail.value && !!this.date.value && this.hour.value !== ''; }
  private get draftKey() { return 'alpine.snow-report.' + this.resort?.id; }
  private get surface() { return this.form.elements.namedItem('surface') as RadioNodeList; }
  private restore() {
    if (!this.resort) return;
    let draft: Partial<Draft> = {};
    try { draft = JSON.parse(sessionStorage.getItem(this.draftKey) ?? '{}') ?? {}; } catch { /* Storage is optional. */ }
    const local = resortClock(this.resort.regionId);
    this.date.value = draft.date || local.date;
    this.trail.querySelector('[data-previous-map]')?.remove();
    const oldName = draft.trail && historicalReportTrail(this.resort.id, draft.trail);
    if (oldName && draft.trail) {
      const option = new Option(oldName + ' (previous map)', draft.trail);
      option.dataset.previousMap = '';
      this.trail.add(option);
    }
    this.trail.value = draft.trail ?? '';
    this.surface.value = draft.surface ?? '';
    this.setHours(draft.hour ?? (local.hour >= 8 && local.hour < 16 ? String(local.hour) : ''));
    this.observation.hidden = this.validContext();
    this.sync();
  }
  private saveDraft() {
    const draft: Draft = {trail:this.trail.value, date:this.date.value, hour:this.hour.value, surface:this.surface.value};
    try { sessionStorage.setItem(this.draftKey, JSON.stringify(draft)); } catch { /* Storage is optional. */ }
  }
  private sync() {
    this.fields.disabled = this.busy;
    this.submit.disabled = this.busy || !this.signIn.authenticated;
    const trail = this.trail.selectedOptions[0]?.text;
    this.context.textContent = [this.trail.value && trail, this.date.value, this.hour.value && this.hour.selectedOptions[0]?.text + ' resort time'].filter(Boolean).join(' · ');
    if (!this.validContext()) this.observation.hidden = false;
  }
  private setHours(selected: string) {
    if (!this.resort) return;
    const local = resortClock(this.resort.regionId);
    this.date.max = local.date;
    const options = [new Option('Choose an hour', '')];
    for (let hour = 8; hour < 16; hour++) {
      const option = new Option(`${String(hour).padStart(2,'0')}:00–${String(hour + 1).padStart(2,'0')}:00`, String(hour));
      option.disabled = this.date.value > local.date || (this.date.value === local.date && hour > local.hour);
      options.push(option);
    }
    this.hour.replaceChildren(...options);
    if (options.some(o => o.value === selected && !o.disabled)) this.hour.value = selected;
  }
  private setStatus(message: string, tone: '' | 'error' | 'ok' = '') {
    this.status.textContent = message;
    if (tone) this.status.dataset.statusTone = tone;
    else delete this.status.dataset.statusTone;
  }
  private async send() {
    if (!this.resort || this.busy || !this.signIn.authenticated || !this.form.reportValidity()) return;
    const generation = this.generation;
    const resortId = this.resort.id;
    const payload = {resortId, trail:this.trail.value, date:this.date.value, hour:Number(this.hour.value), surface:this.surface.value};
    const invite = (this.form.elements.namedItem('invite') as HTMLInputElement | null)?.value.trim();
    this.saveDraft();
    this.busy = true;
    this.sync();
    this.setStatus('Sending your report…');
    try {
      const response = await fetch('/api/trail-reports', {method:'POST', credentials:'same-origin',
        headers:{'Content-Type':'application/json', ...(invite && {'X-Heavenly-Invite':invite})},
        body:JSON.stringify(payload), signal:AbortSignal.timeout(15000)});
      const result = await response.json().catch(() => ({})) as { code?: string; error?: string; received?: boolean };
      if (generation !== this.generation) return;
      if (response.status === 401 || result.code === 'email_unverified') {
        this.setStatus('Your draft is saved.', 'error');
        return this.signIn.clear(result.error || 'Sign in again to send.');
      }
      if (!response.ok || result.received !== true) throw Error(result.error || 'Delivery could not be confirmed. Your selections are here to retry.');
      this.setStatus('Report received. Thanks for sharing what you skied.', 'ok');
      this.form.querySelectorAll<HTMLInputElement>('[name=surface]').forEach(radio => { radio.checked = false; });
      try { sessionStorage.removeItem(this.draftKey); } catch { /* Storage is optional. */ }
    } catch (e) {
      if (generation === this.generation) this.setStatus(e instanceof Error && !(e instanceof TypeError || e instanceof SyntaxError || e instanceof DOMException) ? e.message : 'Delivery could not be confirmed. Your selections are here to retry.', 'error');
    } finally {
      if (generation === this.generation) { this.busy = false; this.sync(); }
    }
  }
}
