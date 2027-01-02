import { describe, expect, it, vi } from 'vitest';
import { createFocusTrap } from '../src/ui/focusTrap.ts';
import { bindHorizontalArrowNav } from '../src/ui/rovingFocus.ts';
import { bindAspectRoseInteraction } from '../src/ui/AlpineTelemetryWidgets.ts';

class FakeElement {
  public hidden = false;
  public disabled = false;
  public isConnected = true;
  public offsetParent: object | null = {};
  public attrs = new Map<string, string>();
  public dataset: Record<string, string> = {};
  public textContent = '';
  public classList = {
    set: new Set<string>(),
    add: (c: string) => this.classList.set.add(c),
    remove: (c: string) => this.classList.set.delete(c),
    toggle: (c: string, force?: boolean) => {
      const next = force ?? !this.classList.set.has(c);
      if (next) this.classList.set.add(c);
      else this.classList.set.delete(c);
    },
    contains: (c: string) => this.classList.set.has(c),
  };
  private listeners = new Map<string, Array<(e: unknown) => void>>();
  public children: FakeElement[] = [];
  public parent: FakeElement | null = null;
  public tagName: string;

  constructor(tagName: string, private ownerDoc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
  }

  append(...els: FakeElement[]) {
    for (const el of els) {
      el.parent = this;
      this.children.push(el);
    }
  }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  hasAttribute(k: string) { return this.attrs.has(k); }
  getClientRects() { return this.hidden ? [] : [{}]; }
  focus() { this.ownerDoc.activeElement = this; }
  click() { this.dispatch('click', { target: this }); }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some(c => c.contains(node));
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parent;
    }
    return null;
  }
  matches(selector: string): boolean {
    const parts = selector.split(',').map(s => s.trim());
    return parts.some(part => {
      if (part === '[hidden]') return this.hidden;
      if (part === 'button') return this.tagName === 'BUTTON';
      if (part === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this.disabled;
      if (part === 'a[href]') return this.tagName === 'A' && this.attrs.has('href');
      if (part === 'svg') return this.tagName === 'SVG';
      if (part === '.aspect-wedge') return this.classList.contains('aspect-wedge');
      const m = part.match(/^\.aspect-wedge\[data-aspect="([^"]+)"\]\[data-band="([^"]+)"\]$/);
      if (m) {
        return this.classList.contains('aspect-wedge') && this.dataset.aspect === m[1] && this.dataset.band === m[2];
      }
      return false;
    });
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter(item => item !== fn));
  }
  dispatch(type: string, event: Record<string, unknown>) {
    const list = this.listeners.get(type) ?? [];
    for (const fn of [...list]) fn(event);
  }
}

class FakeDocument {
  public activeElement: FakeElement | null = null;
  private listeners = new Map<string, Array<(e: unknown) => void>>();
  addEventListener(type: string, fn: (e: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter(item => item !== fn));
  }
  dispatch(type: string, event: Record<string, unknown>) {
    const list = this.listeners.get(type) ?? [];
    for (const fn of [...list]) fn(event);
  }
}

function makeEnv() {
  const doc = new FakeDocument();
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevEl = (globalThis as { Element?: unknown }).Element;
  const prevHtml = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible', position: 'static' }) };
  (globalThis as { Element?: unknown }).Element = FakeElement;
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeElement;
  const restore = () => {
    (globalThis as { document?: unknown }).document = prevDoc;
    (globalThis as { window?: unknown }).window = prevWin;
    (globalThis as { Element?: unknown }).Element = prevEl;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHtml;
  };
  return { doc, restore };
}

describe('accessibility helpers', () => {
  it('traps Tab/Shift+Tab, skips hidden/disabled items, handles Escape, and restores focus', () => {
    const { doc, restore } = makeEnv();
    try {
      const opener = new FakeElement('button', doc);
      const dialog = new FakeElement('div', doc);
      const first = new FakeElement('button', doc);
      const hiddenBtn = new FakeElement('button', doc);
      hiddenBtn.hidden = true;
      const disabledBtn = new FakeElement('button', doc);
      disabledBtn.disabled = true;
      const last = new FakeElement('button', doc);
      dialog.append(first, hiddenBtn, disabledBtn, last);

      opener.focus();
      const onEscape = vi.fn();
      const trap = createFocusTrap(dialog as unknown as HTMLElement, { onEscape });
      trap.activate(first as unknown as HTMLElement);
      expect(doc.activeElement).toBe(first);

      // Shift+Tab from first wraps to last
      const e1 = { key: 'Tab', shiftKey: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      doc.dispatch('keydown', e1);
      expect(e1.preventDefault).toHaveBeenCalled();
      expect(doc.activeElement).toBe(last);

      // Tab from last wraps to first
      const e2 = { key: 'Tab', shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      doc.dispatch('keydown', e2);
      expect(e2.preventDefault).toHaveBeenCalled();
      expect(doc.activeElement).toBe(first);

      // Escape triggers callback
      const e3 = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
      doc.dispatch('keydown', e3);
      expect(onEscape).toHaveBeenCalledTimes(1);

      trap.deactivate(true);
      expect(trap.isActive()).toBe(false);
      expect(doc.activeElement).toBe(opener);
    } finally {
      restore();
    }
  });

  it('moves focus horizontally across visible enabled buttons with wrap, Home, and End', () => {
    const { doc, restore } = makeEnv();
    try {
      const group = new FakeElement('div', doc);
      const b1 = new FakeElement('button', doc);
      const bHidden = new FakeElement('button', doc);
      bHidden.hidden = true;
      const b2 = new FakeElement('button', doc);
      const b3 = new FakeElement('button', doc);
      group.append(b1, bHidden, b2, b3);
      bindHorizontalArrowNav(group as unknown as HTMLElement, 'button');

      b1.focus();
      group.dispatch('keydown', { key: 'ArrowRight', target: b1, preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(b2);

      group.dispatch('keydown', { key: 'End', target: b2, preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(b3);

      group.dispatch('keydown', { key: 'ArrowRight', target: b3, preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(b1);

      group.dispatch('keydown', { key: 'ArrowLeft', target: b1, preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(b3);

      group.dispatch('keydown', { key: 'Home', target: b3, preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(b1);
    } finally {
      restore();
    }
  });

  it('steps aspect-rose wedges clockwise/counter-clockwise and across elevation bands', () => {
    const { doc, restore } = makeEnv();
    try {
      const container = new FakeElement('div', doc);
      const readout = new FakeElement('div', doc);
      const svg = new FakeElement('svg', doc);
      const octants = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
      const bands = ['top', 'mid', 'base'];
      const wedges = new Map<string, FakeElement>();
      for (const octant of octants) {
        for (const band of bands) {
          const w = new FakeElement('path', doc);
          w.classList.add('aspect-wedge');
          w.dataset = { aspect: octant, band, readout: `${octant}-${band}` };
          svg.append(w);
          wedges.set(`${octant}:${band}`, w);
        }
      }
      container.append(svg);
      bindAspectRoseInteraction(container as unknown as HTMLElement, readout as unknown as HTMLElement);

      const start = wedges.get('N:mid')!;
      start.focus();
      container.dispatch('keydown', { key: 'ArrowRight', target: start, preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(wedges.get('NE:mid'));
      expect(readout.textContent).toBe('NE-mid');

      container.dispatch('keydown', { key: 'ArrowLeft', target: wedges.get('N:mid'), preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(wedges.get('NW:mid'));
      expect(readout.textContent).toBe('NW-mid');

      container.dispatch('keydown', { key: 'ArrowUp', target: wedges.get('NW:base'), preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(wedges.get('NW:mid'));
      expect(readout.textContent).toBe('NW-mid');

      container.dispatch('keydown', { key: 'ArrowUp', target: wedges.get('NW:mid'), preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(wedges.get('NW:top'));
      expect(readout.textContent).toBe('NW-top');

      container.dispatch('keydown', { key: 'ArrowDown', target: wedges.get('NW:top'), preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(wedges.get('NW:mid'));
      expect(readout.textContent).toBe('NW-mid');

      container.dispatch('keydown', { key: 'ArrowDown', target: wedges.get('NW:mid'), preventDefault: vi.fn() });
      expect(doc.activeElement).toBe(wedges.get('NW:base'));
      expect(readout.textContent).toBe('NW-base');
    } finally {
      restore();
    }
  });
});
