function isNavigable(el: HTMLElement): boolean {
  if (el.hidden || el.closest('[hidden]')) return false;
  if ('disabled' in el && (el as HTMLButtonElement).disabled) return false;
  if (el.getAttribute('aria-disabled') === 'true') return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  return true;
}

export function bindHorizontalArrowNav(
  container: HTMLElement,
  itemSelector: string,
  options?: { activateOnMove?: boolean; wrap?: boolean },
): () => void {
  const wrap = options?.wrap ?? true;
  const activateOnMove = options?.activateOnMove ?? false;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    const items = Array.from(container.querySelectorAll<HTMLElement>(itemSelector)).filter(isNavigable);
    if (items.length < 2) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>(itemSelector) : null;
    const currentIdx = target ? items.indexOf(target) : -1;
    if (currentIdx === -1) return;

    let nextIdx = currentIdx;
    if (event.key === 'ArrowRight') {
      nextIdx = currentIdx + 1 >= items.length ? (wrap ? 0 : items.length - 1) : currentIdx + 1;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = currentIdx - 1 < 0 ? (wrap ? items.length - 1 : 0) : currentIdx - 1;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = items.length - 1;
    }

    if (nextIdx === currentIdx && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    const nextEl = items[nextIdx];
    nextEl.focus({ preventScroll: true });
    if (activateOnMove) nextEl.click();
  };

  container.addEventListener('keydown', onKeyDown);
  return () => container.removeEventListener('keydown', onKeyDown);
}
