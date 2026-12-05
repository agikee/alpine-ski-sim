export class ReportSignIn {
  private expiresAt = 0;
  private generation = 0;
  private timer?: number;
  private readonly button: HTMLButtonElement;
  private readonly message: HTMLElement;
  private readonly retry: HTMLButtonElement;
  private readonly signOut: HTMLButtonElement;
  private notice = '';

  constructor(panel: HTMLElement, private readonly changed: () => void) {
    this.button = panel.querySelector('[data-google-button]')!;
    this.message = panel.querySelector('[data-google-message]')!;
    this.retry = panel.querySelector('[data-google-retry]')!;
    this.signOut = panel.querySelector('[data-google-signout]')!;
    this.retry.onclick = () => void this.prepare();
    this.button.onclick = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.message.textContent = 'You appear to be offline. Your draft is saved — reconnect to sign in.';
        this.retry.hidden = false;
        return;
      }
      const params = new URLSearchParams({ query: window.location.search });
      window.location.assign('/api/auth/google/start?' + params);
    };
    this.signOut.onclick = () => void this.update(true);
  }

  get authenticated() { return Date.now() < this.expiresAt; }

  resume(hash: string) {
    this.notice = hash === '#report-signin-failed' ? 'Could not verify your Google account. Try again with a verified email.'
      : hash === '#report-signin-cancelled' ? 'Sign-in cancelled.' : '';
  }

  prepare() { return this.update(false); }

  clear(message: string) {
    this.generation++;
    window.clearTimeout(this.timer);
    this.expiresAt = 0;
    this.button.hidden = false;
    this.signOut.hidden = true;
    this.message.textContent = message;
    this.changed();
  }

  private async update(logout: boolean) {
    const generation = ++this.generation;
    this.signOut.disabled = logout;
    this.retry.hidden = true;
    try {
      const response = await fetch('/api/report-auth', {
        method: logout ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (generation !== this.generation) return;
      window.clearTimeout(this.timer);
      this.expiresAt = result.authenticated && Number.isFinite(result.expiresAt) ? result.expiresAt : 0;
      const enabled = logout || result.enabled;
      this.button.hidden = !enabled || this.authenticated;
      this.retry.hidden = Boolean(enabled);
      this.signOut.hidden = !this.authenticated;
      if (this.authenticated) {
        this.timer = window.setTimeout(() => this.clear('Your session expired. Sign in again to share your report.'), this.expiresAt - Date.now());
      }
      this.message.textContent = this.authenticated ? 'Google account verified.' : !enabled ? 'Reporting is unavailable until Google sign-in is configured.'
        : logout ? 'Signed out.' : this.notice || 'Sign in with a verified Google account to share a report.';
      this.notice = '';
      this.changed();
    } catch {
      if (generation !== this.generation) return;
      this.message.textContent = logout ? 'Sign-out could not be confirmed. Try again.' : 'Could not reach the report service. Try again.';
      this.retry.hidden = logout;
    } finally {
      if (generation === this.generation) this.signOut.disabled = false;
    }
  }
}
