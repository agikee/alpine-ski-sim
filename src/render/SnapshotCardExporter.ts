import {
  computeElevationSnowProfile,
  computeExperienceReport,
  formatHourLabel,
  formatTemp,
  type MountainConditionsSnapshot,
} from '../sim/MountainConditionsEngine.ts';
import { forecastSource } from '../sim/forecastTrust.ts';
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
  ctx.fillStyle = '#141624';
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

  // 2. Subtle top vignette & Mountain Atlas bottom scrim for crisp legibility while showcasing the 3D peaks
  const topGrad = ctx.createLinearGradient(0, 0, 0, 120);
  topGrad.addColorStop(0, 'rgba(20, 22, 36, 0.56)');
  topGrad.addColorStop(1, 'rgba(20, 22, 36, 0.0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, width, 120);

  const botGrad = ctx.createLinearGradient(0, height - 256, 0, height);
  botGrad.addColorStop(0, 'rgba(20, 22, 36, 0.0)');
  botGrad.addColorStop(0.38, 'rgba(20, 22, 36, 0.72)');
  botGrad.addColorStop(1, 'rgba(20, 22, 36, 0.94)');
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, height - 256, width, 256);

  const { snap, units, riderProfile, activeTrailName } = input;
  const exp = input.experience ?? computeExperienceReport(snap, undefined, units, riderProfile);
  const elevProf = computeElevationSnowProfile(snap);
  const hourStr = formatHourLabel(snap.selectedHour);
  const scenarioShort = snap.resort.scenarios?.[snap.scenarioId]?.shortLabel ?? snap.scenarioId;
  const srcLabel =
    snap.dataSource === 'live_api'
      ? forecastSource(snap).toUpperCase()
      : snap.dataSource === 'live_modified'
        ? 'LIVE · CUSTOM'
        : scenarioShort.toUpperCase();

  const fontStack = "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', system-ui, sans-serif";

  // 3. Top-left Mountain Atlas brand + date + time + source pill
  ctx.font = `700 15px ${fontStack}`;
  const forecastDate =
    snap.weatherObservation?.forecastDate ?? snap.weatherObservation?.localTimeIso?.slice(0, 10);
  const brandText = forecastDate
    ? `Snow on the Slopes  ·  ${forecastDate}  ·  ${hourStr}  ·  ${srcLabel}`
    : `Snow on the Slopes  ·  ${hourStr}  ·  ${srcLabel}`;
  const pillW = Math.min(width - 64, ctx.measureText(brandText).width + 36);
  drawRoundedRect(ctx, 32, 26, pillW, 38, 19);
  ctx.fillStyle = 'rgba(27, 29, 48, 0.92)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(215, 247, 106, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#f8f9fc';
  ctx.textBaseline = 'middle';
  ctx.fillText(brandText, 50, 45);

  // 4. Bottom-right Mountain Atlas Ride Score Card
  const scoreCardW = 248;
  const scoreCardH = 132;
  const scoreX = width - scoreCardW - 36;
  const scoreY = height - scoreCardH - 46;
  const scoreAccent =
    exp.tier === 'good' ? '#d7f76a' : exp.tier === 'warn' ? '#fbbf24' : '#f87171';
  const scoreBg =
    exp.tier === 'good'
      ? 'rgba(215, 247, 106, 0.16)'
      : exp.tier === 'warn'
        ? 'rgba(251, 191, 36, 0.18)'
        : 'rgba(248, 113, 113, 0.18)';

  drawRoundedRect(ctx, scoreX, scoreY, scoreCardW, scoreCardH, 16);
  ctx.fillStyle = 'rgba(27, 29, 48, 0.94)';
  ctx.fill();
  ctx.strokeStyle = scoreAccent;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Score inner header pill
  drawRoundedRect(ctx, scoreX + 16, scoreY + 14, scoreCardW - 32, 26, 13);
  ctx.fillStyle = scoreBg;
  ctx.fill();
  ctx.fillStyle = scoreAccent;
  ctx.font = `700 12.5px ${fontStack}`;
  ctx.textAlign = 'center';
  ctx.fillText(`${PROFILE_LABELS[riderProfile].toUpperCase()} REPORT`, scoreX + scoreCardW * 0.5, scoreY + 27);

  const scoreStr = exp.overallScore.toFixed(1);
  const denomStr = ' /10';
  ctx.font = `800 42px ${fontStack}`;
  const scoreW = ctx.measureText(scoreStr).width;
  ctx.font = `600 20px ${fontStack}`;
  const denomW = ctx.measureText(denomStr).width;
  const startScoreX = scoreX + (scoreCardW - (scoreW + denomW)) * 0.5;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = `800 42px ${fontStack}`;
  ctx.fillText(scoreStr, startScoreX, scoreY + 74);
  ctx.fillStyle = '#9ea4c4';
  ctx.font = `600 20px ${fontStack}`;
  ctx.fillText(denomStr, startScoreX + scoreW, scoreY + 80);
  ctx.textAlign = 'center';

  ctx.fillStyle = scoreAccent;
  ctx.font = `700 15.5px ${fontStack}`;
  ctx.fillText(exp.summaryLabel, scoreX + scoreCardW * 0.5, scoreY + 111);
  ctx.textAlign = 'left';

  // 5. Bottom-left Resort Name, Region/Run, Headline, and 3 Snow-Layer Chips
  const leftMaxW = scoreX - 64;
  ctx.fillStyle = '#d7f76a';
  ctx.font = `700 15.5px ${fontStack}`;
  const subLine = activeTrailName
    ? `${snap.resort.region}  ·  ${activeTrailName}`
    : `${snap.resort.region}  ·  ${snap.resort.modeledPodLabel ?? snap.resort.shortName}`;
  ctx.fillText(truncateText(ctx, subLine, leftMaxW), 36, height - 172);

  ctx.fillStyle = '#ffffff';
  ctx.font = `800 38px ${fontStack}`;
  ctx.fillText(truncateText(ctx, snap.resort.name, leftMaxW), 36, height - 134);

  ctx.fillStyle = '#dde1f2';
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
  const chipGap = 10;
  const maxChipW = Math.min(270, Math.floor((scoreX - 52 - chipGap * Math.max(0, bands.length - 1)) / Math.max(1, bands.length)));
  ctx.font = `700 13.5px ${fontStack}`;
  for (const b of bands) {
    const txt = `${b.label} ${b.temp} · ${b.surf}`;
    const cw = Math.min(maxChipW, ctx.measureText(txt).width + 24);
    if (chipX + cw > scoreX - 16) break;
    drawRoundedRect(ctx, chipX, chipY, cw, 30, 8);
    ctx.fillStyle = 'rgba(27, 29, 48, 0.90)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(92, 97, 134, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f2f4fb';
    ctx.fillText(truncateText(ctx, txt, cw - 20), chipX + 12, chipY + 15.5);
    chipX += cw + chipGap;
  }

  // 6. Clean Attribution Footer
  ctx.fillStyle = 'rgba(202, 207, 232, 0.88)';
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
