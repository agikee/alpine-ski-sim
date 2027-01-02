const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    if (el.hidden || el.closest('[hidden]')) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (typeof window !== 'undefined') {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      // In real browsers, skip elements with no layout box (except fixed elements).
      if (el.offsetParent === null && style.position !== 'fixed' && typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
        return false;
      }
    }
    return true;
  });
}

export interface FocusTrapController {
  activate: (initialFocus?: HTMLElement | null) => void;
  deactivate: (restoreFocus?: boolean) => void;
  isActive: () => boolean;
}

export function createFocusTrap(
  container: HTMLElement,
  options?: {
    onEscape?: () => void;
    fallbackFocus?: () => HTMLElement | null;
  },
): FocusTrapController {
  let active = false;
  let previousFocus: HTMLElement | null = null;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!active) return;
    if (event.key === 'Escape' && options?.onEscape) {
      event.preventDefault();
      event.stopPropagation();
      options.onEscape();
      return;
    }
    if (event.key !== 'Tab') return;

    const focusables = getFocusableElements(container);
    if (focusables.length === 0) {
      event.preventDefault();
      if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
      container.focus({ preventScroll: true });
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (!current || !container.contains(current)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus({ preventScroll: true });
      return;
    }

    if (event.shiftKey && current === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  };

  const activate = (initialFocus?: HTMLElement | null): void => {
    if (!active) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      active = true;
      document.addEventListener('keydown', onKeyDown, true);
    }
    const target = initialFocus && !initialFocus.hidden
      ? initialFocus
      : (getFocusableElements(container)[0] ?? container);
    if (target === container && !container.hasAttribute('tabindex')) {
      container.setAttribute('tabindex', '-1');
    }
    target.focus({ preventScroll: true });
  };

  const deactivate = (restoreFocus = true): void => {
    if (!active) return;
    active = false;
    document.removeEventListener('keydown', onKeyDown, true);
    const prev = previousFocus;
    previousFocus = null;
    if (!restoreFocus) return;
    const canFocus = (el: HTMLElement | null | undefined): el is HTMLElement =>
      Boolean(el && el.isConnected && !el.hidden && !el.closest('[hidden]') && (el.getClientRects?.().length ?? 1) > 0);
    if (canFocus(prev)) {
      prev.focus({ preventScroll: true });
    } else {
      const fallback = options?.fallbackFocus?.();
      if (canFocus(fallback)) fallback.focus({ preventScroll: true });
    }
  };

  return {
    activate,
    deactivate,
    isActive: () => active,
  };
}
