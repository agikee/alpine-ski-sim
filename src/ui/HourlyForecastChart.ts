import { formatHourLabel, type ConditionOutlook, type MountainConditionsSnapshot } from '../sim/MountainConditionsEngine.ts';
import type { UnitSystem } from '../sim/types.ts';

const metrics = {
  quality: { label: 'Ride quality', heading: 'Predicted ride quality' },
  temperature: { label: 'Temperature', heading: 'Mid-mountain temperature' },
  snowfall: { label: 'Snowfall', heading: 'New snow per hour' },
} as const;
type Metric = keyof typeof metrics;
interface ForecastData {
  snap: MountainConditionsSnapshot;
  units: UnitSystem;
  outlook: ConditionOutlook;
}

export const hourlyChartMarkup = `
  <div class="forecast-metrics" role="group" aria-label="Forecast measure">
    ${Object.entries(metrics).map(([id, m]) => `<button type="button" data-metric="${id}" aria-pressed="${id === 'quality'}">${m.label}</button>`).join('')}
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

// The first and last points are inset so their bars and selection markers fit.
const plotX = (hour: number) => 6 + (hour - 8) / 8 * 388;

export class HourlyForecastChart {
  private metric: Metric = 'quality';
  private readonly svg: SVGSVGElement;
  private lastKey = '';
  private low = 0;
  private high = 10;
  private data?: ForecastData;

  constructor(private readonly root: HTMLElement, selectHour: (hour: number, dragging?: boolean) => void) {
    this.svg = root.querySelector('svg')!;
    root.querySelectorAll<HTMLButtonElement>('[data-metric]').forEach(button => {
      button.addEventListener('click', () => {
        this.metric = button.dataset.metric as Metric;
        if (this.data) this.draw(this.data);
      });
    });
    const selectAt = (e: PointerEvent) => {
      const rect = this.svg.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width * 400;
      if (!this.data?.snap.hourly.length) return;
      selectHour(Math.max(8, Math.min(16, Math.round((8 + (x - 6) / 388 * 8) * 4) / 4)), true);
    };
    this.svg.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      this.svg.setPointerCapture(e.pointerId);
      selectAt(e);
    });
    this.svg.addEventListener('pointermove', e => {
      if (this.svg.hasPointerCapture(e.pointerId)) selectAt(e);
    });
    this.svg.addEventListener('keydown', e => {
      if (!this.data?.snap.hourly.length) return;
      const h = this.data.snap.selectedHour;
      const hours: Record<string, number> = { Home: 8, End: 16, ArrowLeft: h - .25, ArrowDown: h - .25, ArrowRight: h + .25, ArrowUp: h + .25 };
      if (!Object.hasOwn(hours, e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      selectHour(Math.max(8, Math.min(16, hours[e.key])));
    });
  }

  render(snap: MountainConditionsSnapshot, units: UnitSystem, outlook: ConditionOutlook): void {
    this.data = { snap, units, outlook };
    this.draw(this.data);
  }

  private draw({ snap, units, outlook }: ForecastData): void {
    const metric = this.metric;
    const imperial = units === 'imperial';
    const points = metric === 'quality' ? outlook.hourly.map(p => ({ hour: p.hour, value: p.score }))
      : snap.hourly.map(p => ({
        hour: p.hour,
        value: metric === 'temperature' ? (imperial ? p.midTempC * 9 / 5 + 32 : p.midTempC)
          : p.snowfallCmHr / (imperial ? 2.54 : 1),
      }));
    const unit = metric === 'quality' ? '/10' : metric === 'temperature' ? (imperial ? '°F' : '°C') : (imperial ? ' in/h' : ' cm/h');
    const format = (value: number) => {
      if (metric === 'temperature') return String(Math.round(value));
      if (metric === 'snowfall' && value > 0 && value < 0.05) return '<0.1';
      return value.toFixed(1);
    };
    const key = [metric, units, ...points.map(p => p.hour + '/' + p.value)].join('|');
    if (this.lastKey !== key) {
      this.lastKey = key;
      this.root.dataset.metric = metric;
      this.root.querySelectorAll<HTMLElement>('[data-metric]').forEach(button =>
        button.setAttribute('aria-pressed', String(button.dataset.metric === metric)));
      this.root.querySelector('h3')!.textContent = metrics[metric].heading;
      const summary = this.root.querySelector<HTMLElement>('#fg-summary')!;
      const axis = this.root.querySelector<HTMLElement>('.forecast-scale')!;
      this.svg.innerHTML = '';
      axis.replaceChildren();
      if (points.length) {
        const min = Math.min(...points.map(p => p.value));
        const max = Math.max(...points.map(p => p.value));
        const peak = points.find(p => p.value === max)!;
        const range = format(min) + unit + ' to ' + format(max) + unit;
        if (metric === 'quality') {
          summary.textContent = min === max ? 'Higher means better riding for your style. Conditions score the same all day.'
            : `Higher means better riding for your style. The score peaks at ${format(max)}/10 at ${formatHourLabel(peak.hour)}.`;
        } else if (metric === 'temperature') {
          summary.textContent = format(min) === format(max) ? `About ${format(max)}${unit} throughout the day.` : `Ranges from ${range} during the ski day.`;
        } else {
          if (max === 0) summary.textContent = 'No new snowfall is predicted during the ski day.';
          else if (format(min) === format(max)) summary.textContent = `Steady snowfall of ${format(max)}${unit} through the ski day.`;
          else summary.textContent = `Heaviest snowfall at ${formatHourLabel(peak.hour)} · ${format(max)}${unit}.`;
        }
        const low = metric === 'temperature' ? Math.floor(min) - 1 : 0;
        const high = metric === 'quality' ? 10 : metric === 'temperature' ? Math.ceil(max) + 1 : Math.max(1, Math.ceil(max));
        this.low = low;
        this.high = high;
        const y = (v: number) => 60 - (v - low) / (high - low) * 56;
        for (const n of [high, (high + low) / 2, low]) {
          const tick = document.createElement('span');
          tick.textContent = String(Number(n.toFixed(1))) + (metric === 'quality' ? '' : unit);
          axis.append(tick);
        }
        const grid = [4, 32, 60].map(v => `<line class="chart-grid" x1="6" x2="394" y1="${v}" y2="${v}"/>`).join('');
        const shape = metric === 'snowfall'
          ? points.map(p => `<rect class="chart-bar" x="${plotX(p.hour) - 5}" width="10" y="${y(p.value)}" height="${60 - y(p.value)}"/>`).join('')
          : `<polyline class="chart-line" points="${points.map(p => plotX(p.hour) + ',' + y(p.value)).join(' ')}"/>`;
        const freezing = imperial ? 32 : 0;
        const crossesFreezing = metric === 'temperature' && min < freezing && max > freezing;
        if (crossesFreezing) summary.textContent += ` The dashed horizontal line marks freezing (${freezing}${unit}).`;
        const freezeLine = crossesFreezing ? `<line class="chart-freezing" x1="6" x2="394" y1="${y(freezing)}" y2="${y(freezing)}"/>` : '';
        this.svg.innerHTML = grid + freezeLine + shape + '<line class="chart-cursor" y1="2" y2="62"/><circle class="chart-point" r="3.4"/>';
      } else summary.textContent = 'Hourly estimates are unavailable.';
    }
    this.svg.setAttribute('aria-disabled', String(!points.length));
    const readout = this.root.querySelector<HTMLElement>('#fg-live-readout')!;
    if (!points.length) {
      readout.textContent = '';
      this.svg.removeAttribute('aria-valuetext');
      this.svg.removeAttribute('aria-valuenow');
      return;
    }
    const hour = snap.selectedHour;
    const right = points.findIndex(p => p.hour >= hour);
    const end = points[right < 0 ? points.length - 1 : right];
    const start = points[right > 0 ? right - 1 : 0];
    const fraction = end.hour > start.hour ? Math.max(0, Math.min(1, (hour - start.hour) / (end.hour - start.hour))) : 0;
    const value = start.value + fraction * (end.value - start.value);
    const label = `${formatHourLabel(hour)} local · ${format(value)}${unit}`;
    readout.textContent = label;
    this.svg.setAttribute('aria-valuenow', String(hour));
    this.svg.setAttribute('aria-valuetext', label);
    const cursor = this.svg.querySelector('.chart-cursor')!;
    cursor.setAttribute('x1', String(plotX(hour)));
    cursor.setAttribute('x2', String(plotX(hour)));
    const point = this.svg.querySelector('.chart-point')!;
    point.setAttribute('cx', String(plotX(hour)));
    point.setAttribute('cy', String(60 - (value - this.low) / (this.high - this.low) * 56));
  }
}
