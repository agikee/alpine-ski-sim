import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compactDepthLabel,
  escapeHtml,
  formatMonthDay,
  formatShortDayHeader,
} from '../src/ui/widgetFormat.ts';

describe('AlpineTelemetryWidgets lazy chunk & widgetFormat', () => {
  it('excludes AlpineTelemetryWidgets.ts and HourlyForecastChart.ts from alpine-hud in vite.config.ts', () => {
    const viteCfg = fs.readFileSync('vite.config.ts', 'utf8');
    expect(viteCfg).toContain("!id.includes('AlpineTelemetryWidgets.ts')");
    expect(viteCfg).toContain("!id.includes('HourlyForecastChart.ts')");
  });

  it('escapes HTML, formats short day headers, and formats compact snow depth labels', () => {
    expect(escapeHtml('<a href="x">&</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
    expect(formatMonthDay('2027-01-03')).toBe('Jan 3');
    expect(formatShortDayHeader('2027-01-02', 0)).toEqual({ short: 'Today', sub: 'Jan 2' });
    expect(formatShortDayHeader('2027-01-03', 1)).toEqual({ short: 'Tmrw', sub: 'Jan 3' });
    expect(formatShortDayHeader('2027-01-04', 2)).toEqual({ short: 'Mon', sub: 'Jan 4' });
    expect(compactDepthLabel(0.2, 'metric')).toBe('—');
    expect(compactDepthLabel(14, 'metric')).toBe('+14 cm');
    expect(compactDepthLabel(1, 'imperial')).toBe('+<1"');
    expect(compactDepthLabel(12.7, 'imperial')).toBe('+5"');
  });
});
