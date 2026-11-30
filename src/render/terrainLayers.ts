import type { OverlayMode, PerceivedSurface } from '../sim/types.ts';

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

export const surfaceCategory: Record<PerceivedSurface, keyof typeof SNOW_SURFACES> = {
  'Blue Ice': 'ice', 'Sun Crust': 'ice', 'Fresh Powder': 'powder', Corduroy: 'groomed',
  'Spring Corn': 'corn', 'Heavy Slush': 'slush', 'Packed Chalk': 'mixed', Moguls: 'mixed',
};

export const surfaceDash = { ice: '4 1 1 1', powder: '0.4 2.2', groomed: '3 1',
  corn: '1.5 2', slush: '5 2.5', mixed: '0' } as const;
