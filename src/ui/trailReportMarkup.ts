import { IS_HEAVENLY_BETA } from '../deployment.ts';
import { SURFACES } from '../sim/trailReports.ts';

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
