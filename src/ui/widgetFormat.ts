import type { UnitSystem } from '../sim/types.ts';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function formatMonthDay(dateIso: string): string {
  const parts = dateIso.split('-').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[parts[1] - 1] ?? ''} ${parts[2]}`;
}

export function formatShortDayHeader(dateIso: string, dayIdx: number): { short: string; sub: string } {
  if (dayIdx === 0) return { short: 'Today', sub: formatMonthDay(dateIso) };
  if (dayIdx === 1) return { short: 'Tmrw', sub: formatMonthDay(dateIso) };
  const ms = Date.parse(`${dateIso}T12:00:00Z`);
  if (!Number.isFinite(ms)) return { short: dateIso.slice(5), sub: '' };
  const d = new Date(ms);
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] ?? '';
  return { short: weekday, sub: formatMonthDay(dateIso) };
}

export function compactDepthLabel(cm: number, units: UnitSystem): string {
  if (cm < 0.8) return '—';
  if (units === 'imperial') {
    const inches = cm / 2.54;
    return inches < 1 ? '+<1"' : `+${Math.round(inches)}"`;
  }
  return `+${Math.round(cm)} cm`;
}
