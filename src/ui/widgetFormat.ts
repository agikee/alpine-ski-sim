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

export const HOURLY_CHART_METRICS = {
  quality: { label: 'Ride quality', heading: 'Predicted ride quality' },
  temperature: { label: 'Temperature', heading: 'Mid-mountain temperature' },
  snowfall: { label: 'Snowfall', heading: 'New snow per hour' },
} as const;

export const hourlyChartMarkup = `
  <div class="forecast-metrics" role="group" aria-label="Forecast measure">
    ${Object.entries(HOURLY_CHART_METRICS).map(([id, m]) => `<button type="button" data-metric="${id}" aria-pressed="${id === 'quality'}">${m.label}</button>`).join('')}
  </div>
  <div class="forecast-chart-heading"><h3 id="fg-heading"></h3><span id="fg-live-readout"></span></div>
  <p id="fg-summary"></p>
  <div class="forecast-plot">
    <div class="forecast-scale" aria-hidden="true"></div>
    <div class="forecast-series">
      <svg id="forecast-graph-svg" viewBox="0 0 400 64" preserveAspectRatio="none" tabindex="0" role="slider"
        aria-label="Forecast hour" aria-describedby="fg-heading fg-summary fg-instruction" aria-valuemin="8" aria-valuemax="16"></svg>
      <div class="forecast-hours" aria-hidden="true"><span>08:00</span><span>12:00</span><span>16:00</span></div>
    </div>
  </div>
  <p id="fg-instruction">Select an hour to view it on the mountain.</p>`;
