import type { OverlayMode } from '../sim/types.ts';

export const DEFAULT_TERRAIN_LAYER: OverlayMode = 'snow_quality';

export const SNOW_SURFACES = {
  powder: { label: 'Powder', color: '#29bdfa' },
  groomed: { label: 'Groomed', color: '#24cc75' },
  corn: { label: 'Spring corn', color: '#f2c738' },
  slush: { label: 'Slush', color: '#f5751f' },
  ice: { label: 'Firm / icy', color: '#ad42e0' },
  mixed: { label: 'Mixed snow', color: '#94b8db' },
} as const;

export const FREEZING_LINE_COLOR = '#24ebff';
