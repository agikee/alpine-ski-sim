import { SNOW_SURFACES, surfaceDash } from '../render/terrainLayers.ts';

export const surfaceKeyMarkup = Object.entries(SNOW_SURFACES).map(([key, surface]) =>
  `<li><svg width="21" height="10" aria-hidden="true"><path d="M2 5H19" stroke="${surface.color}" stroke-width="8" stroke-linecap="round"/><path d="M2 5H19" stroke="#243040" stroke-width="2" stroke-dasharray="${surfaceDash[key as keyof typeof SNOW_SURFACES]}"/></svg>${surface.label}</li>`).join('');
