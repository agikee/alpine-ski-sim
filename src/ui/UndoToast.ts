export interface UndoToastOptions {
  message: string;
  undoLabel?: string;
  durationMs?: number;
  onUndo?: () => void;
}

const DEFAULT_DURATION_MS = 5500;

let activeToastEl: HTMLElement | null = null;
let dismissTimer: number | undefined;
let remainingMs = DEFAULT_DURATION_MS;
let timerStartedAt = 0;

function clearToastTimer(): void {
  if (dismissTimer !== undefined) {
    window.clearTimeout(dismissTimer);
    dismissTimer = undefined;
  }
}

export function dismissUndoToast(): void {
  clearToastTimer();
  if (!activeToastEl) return;
  const el = activeToastEl;
  activeToastEl = null;
  el.classList.remove('is-visible');
  el.remove();
}

function scheduleDismiss(ms: number): void {
  clearToastTimer();
  remainingMs = Math.max(800, ms);
  timerStartedAt = Date.now();
  dismissTimer = window.setTimeout(() => {
    dismissUndoToast();
  }, remainingMs);
}

/**
 * Lightweight, accessible non-blocking Undo toast shared by the Landing Page
 * and 3D simulator HUD. Pauses auto-dismiss on hover/focus and dismisses on Esc.
 */
export function showUndoToast(opts: UndoToastOptions): HTMLElement {
  dismissUndoToast();
  const duration = opts.durationMs ?? DEFAULT_DURATION_MS;

  const toast = document.createElement('div');
  toast.className = 'atlas-undo-toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');

  const text = document.createElement('span');
  text.className = 'atlas-undo-toast-msg';
  text.textContent = opts.message;
  toast.append(text);

  if (opts.onUndo) {
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'atlas-undo-toast-btn';
    undoBtn.textContent = opts.undoLabel ?? 'Undo';
    undoBtn.addEventListener('click', () => {
      const fn = opts.onUndo;
      dismissUndoToast();
      fn?.();
    });
    toast.append(undoBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'atlas-undo-toast-close';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => dismissUndoToast());
  toast.append(closeBtn);

  const pause = (): void => {
    if (dismissTimer === undefined) return;
    remainingMs = Math.max(1200, remainingMs - (Date.now() - timerStartedAt));
    clearToastTimer();
  };
  const resume = (): void => {
    if (activeToastEl === toast) scheduleDismiss(remainingMs);
  };
  toast.addEventListener('pointerenter', pause);
  toast.addEventListener('pointerleave', resume);
  toast.addEventListener('focusin', pause);
  toast.addEventListener('focusout', resume);
  toast.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      dismissUndoToast();
    }
  });

  document.body.append(toast);
  activeToastEl = toast;
  requestAnimationFrame(() => {
    if (activeToastEl === toast) toast.classList.add('is-visible');
  });
  scheduleDismiss(duration);
  return toast;
}
