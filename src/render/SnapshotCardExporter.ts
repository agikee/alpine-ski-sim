import {
  computeElevationSnowProfile,
  computeExperienceReport,
  formatHourLabel,
  formatTemp,
  type MountainConditionsSnapshot,
} from '../sim/MountainConditionsEngine.ts';
import type { ExperienceReport, RiderProfile, UnitSystem } from '../sim/types.ts';

export interface SnapshotCardInput {
  snap: MountainConditionsSnapshot;
  units: UnitSystem;
  riderProfile: RiderProfile;
  activeTrailName?: string | null;
  experience?: ExperienceReport;
  liveGlidePct?: number;
}

export interface SnapshotExportResult {
  ok: boolean;
  filename: string;
  width: number;
  height: number;
}

const PROFILE_LABELS: Record<RiderProfile, string> = {
  family_beginner: 'Family',
  frontside_carver: 'Carver',
  powder_freeride: 'Powder',
  mogul_expert: 'Moguls',
};

export function buildSnapshotFilename(resortId: string, now = new Date()): string {
  const safeId = resortId.replace(/[^a-z0-9-]+/gi, '-').toLowerCase() || 'mountain';
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `snow-on-the-slopes-${safeId}-${y}-${m}-${d}.png`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text.length;
  while (cut > 4 && ctx.measureText(`${text.slice(0, cut)}…`).width > maxWidth) {
    cut--;
  }
  return `${text.slice(0, cut).trimEnd()}…`;
}

export function renderSnapshotCardCanvas(
  sourceCanvas: HTMLCanvasElement,
  input: SnapshotCardInput,
  width = 1200,
  height = 675,
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) return out;

  // 1. Background fill + aspect-cover draw of live 3D mountain frame
  ctx.fillStyle = '#0b111d';
  ctx.fillRect(0, 0, width, height);

  const srcW = sourceCanvas.width || sourceCanvas.clientWidth || width;
  const srcH = sourceCanvas.height || sourceCanvas.clientHeight || height;
  if (srcW > 0 && srcH > 0) {
    const srcAspect = srcW / srcH;
    const dstAspect = width / height;
    let sx = 0;
    let sy = 0;
    let sw = srcW;
    let sh = srcH;
    if (srcAspect > dstAspect) {
      sw = srcH * dstAspect;
      sx = (srcW - sw) * 0.5;
    } else {
      sh = srcW / dstAspect;
      sy = (srcH - sh) * 0.5;
    }
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, width, height);
  }

  // 2. Subtle top vignette & rich bottom scrim for guaranteed contrast over bright snow
  const topGrad = ctx.createLinearGradient(0, 0, 0, 140);
  topGrad.addColorStop(0, 'rgba(6, 11, 22, 0.70)');
  topGrad.addColorStop(1, 'rgba(6, 11, 22, 0.0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, width, 140);

  const botGrad = ctx.createLinearGradient(0, height - 270, 0, height);
  botGrad.addColorStop(0, 'rgba(6, 11, 22, 0.0)');
  botGrad.addColorStop(0.36, 'rgba(6, 11, 22, 0.78)');
  botGrad.addColorStop(1, 'rgba(6, 11, 22, 0.96)');
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, height - 270, width, 270);

  const { snap, units, riderProfile, activeTrailName } = input;
  const exp = input.experience ?? computeExperienceReport(snap, undefined, units, riderProfile);
  const elevProf = computeElevationSnowProfile(snap);
  const hourStr = formatHourLabel(snap.selectedHour);
  const scenarioShort = snap.resort.scenarios?.[snap.scenarioId]?.shortLabel ?? snap.scenarioId;
  const srcLabel =
    snap.dataSource === 'live_api'
      ? 'LIVE WEATHER'
      : snap.dataSource === 'live_modified'
        ? 'LIVE · CUSTOM'
        : scenarioShort.toUpperCase();

  const fontStack = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', system-ui, sans-serif";

  // 3. Top-left brand + time + source pill
  ctx.font = `700 16px ${fontStack}`;
  const brandText = `Snow on the Slopes  ·  ${hourStr}  ·  ${srcLabel}`;
  const pillW = Math.min(width - 64, ctx.measureText(brandText).width + 36);
  drawRoundedRect(ctx, 32, 26, pillW, 38, 19);
  ctx.fillStyle = 'rgba(7, 13, 25, 0.86)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.textBaseline = 'middle';
  ctx.fillText(brandText, 50, 45);

  // 4. Bottom-right glowing Ride Score Card
  const scoreCardW = 248;
  const scoreCardH = 132;
  const scoreX = width - scoreCardW - 36;
  const scoreY = height - scoreCardH - 46;
  const scoreAccent =
    exp.tier === 'good' ? '#34d399' : exp.tier === 'warn' ? '#fbbf24' : '#f87171';
  const scoreBg =
    exp.tier === 'good'
      ? 'rgba(16, 185, 129, 0.22)'
      : exp.tier === 'warn'
        ? 'rgba(245, 158, 11, 0.22)'
        : 'rgba(239, 68, 68, 0.22)';

  drawRoundedRect(ctx, scoreX, scoreY, scoreCardW, scoreCardH, 16);
  ctx.fillStyle = 'rgba(8, 15, 29, 0.92)';
  ctx.fill();
  ctx.strokeStyle = scoreAccent;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Score inner header pill
  drawRoundedRect(ctx, scoreX + 16, scoreY + 14, scoreCardW - 32, 26, 13);
  ctx.fillStyle = scoreBg;
  ctx.fill();
  ctx.fillStyle = scoreAccent;
  ctx.font = `700 13px ${fontStack}`;
  ctx.textAlign = 'center';
  ctx.fillText(`${PROFILE_LABELS[riderProfile].toUpperCase()} REPORT`, scoreX + scoreCardW * 0.5, scoreY + 27);

  ctx.fillStyle = '#ffffff';
  ctx.font = `800 42px ${fontStack}`;
  ctx.fillText(`${exp.overallScore.toFixed(1)}`, scoreX + scoreCardW * 0.5 - 24, scoreY + 74);
  ctx.fillStyle = '#94a3b8';
  ctx.font = `600 20px ${fontStack}`;
  ctx.fillText('/10', scoreX + scoreCardW * 0.5 + 34, scoreY + 80);

  ctx.fillStyle = scoreAccent;
  ctx.font = `700 16px ${fontStack}`;
  ctx.fillText(exp.summaryLabel, scoreX + scoreCardW * 0.5, scoreY + 111);
  ctx.textAlign = 'left';

  // 5. Bottom-left Resort Name, Region/Run, Headline, and 3 Snow-Layer Chips
  const leftMaxW = scoreX - 64;
  ctx.fillStyle = '#7dd3fc';
  ctx.font = `700 16px ${fontStack}`;
  const subLine = activeTrailName
    ? `${snap.resort.region}  ·  ${activeTrailName}`
    : `${snap.resort.region}  ·  ${snap.resort.modeledPodLabel ?? snap.resort.shortName}`;
  ctx.fillText(truncateText(ctx, subLine, leftMaxW), 36, height - 172);

  ctx.fillStyle = '#ffffff';
  ctx.font = `800 38px ${fontStack}`;
  ctx.fillText(truncateText(ctx, snap.resort.name, leftMaxW), 36, height - 134);

  ctx.fillStyle = '#dbe6f4';
  ctx.font = `500 18px ${fontStack}`;
  ctx.fillText(truncateText(ctx, snap.verdict.headline, leftMaxW), 36, height - 96);

  // Elevation bands strip (Summit / Mid / Base)
  const bands = elevProf.bands.map((b) => ({
    label: b.title,
    temp: formatTemp(b.tempC, units),
    surf: b.surfaceLabel,
  }));
  let chipX = 36;
  const chipY = height - 66;
  ctx.font = `700 14px ${fontStack}`;
  for (const b of bands) {
    const txt = `${b.label} ${b.temp} · ${b.surf}`;
    const cw = Math.min(270, ctx.measureText(txt).width + 24);
    if (chipX + cw > scoreX - 16) break;
    drawRoundedRect(ctx, chipX, chipY, cw, 30, 8);
    ctx.fillStyle = 'rgba(15, 24, 42, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f1f5f9';
    ctx.fillText(truncateText(ctx, txt, cw - 18), chipX + 12, chipY + 15.5);
    chipX += cw + 10;
  }

  // 6. Clean Attribution Footer
  ctx.fillStyle = 'rgba(182, 198, 220, 0.85)';
  ctx.font = `500 12px ${fontStack}`;
  ctx.textAlign = 'right';
  ctx.fillText(
    '© OpenStreetMap · DEM Mapzen · Weather Open-Meteo · Modeled Simulation',
    width - 36,
    height - 20,
  );
  ctx.textAlign = 'left';

  return out;
}

export async function exportSnapshotCard(
  sourceCanvas: HTMLCanvasElement,
  input: SnapshotCardInput,
): Promise<SnapshotExportResult> {
  const filename = buildSnapshotFilename(input.snap.resort.id);
  const cardCanvas = renderSnapshotCardCanvas(sourceCanvas, input);

  try {
    const dataUrl = cardCanvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return { ok: true, filename, width: cardCanvas.width, height: cardCanvas.height };
  } catch {
    return { ok: false, filename, width: cardCanvas.width, height: cardCanvas.height };
  }
}
