import type { LinkedLiftRideSource } from '../liftTiming.ts';
import type { TrailDifficulty } from '../types.ts';

export interface BakedTrailSpec {
  id: string;
  name: string;
  difficulty: TrailDifficulty;
  halfWidth: number;
  coreStartIdx?: number;
  coreEndIdx?: number;
  mappedReturn?: boolean;
  points: Array<{ x: number; z: number }>;
}

export interface BakedSecondaryLiftSpec {
  name: string;
  type: string;
  rideSeconds?: number;
  rideTimeSource?: LinkedLiftRideSource;
  sourceId?: string;
  via?: Array<{ x: number; z: number }>;
  returnVia?: Array<{ x: number; z: number }>;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
}

export interface BakedLandmarkSpec {
  label: string;
  kind: 'gate' | 'peak' | 'vista';
  x: number;
  z: number;
}

export interface BakedSectorSpec {
  resortId: string;
  podId: string;
  podName: string;
  /** A verified one-way itinerary: primary lift, one linked descent, secondary lift. */
  mappedTransfer?: true;
  /** A one-way, rider-selectable mapped descent with a recorded finish. */
  courseRide?: string;
  /** Riders leaving the primary chair follow its named return run. */
  returnToLift?: true;
  networkElevation?: { baseY: number; summitY: number };
  bbox: [number, number, number, number];
  gridW: number;
  gridH: number;
  worldBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  snowBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  minY: number;
  maxY: number;
  realBaseElevM: number;
  realSummitElevM: number;
  bearingDeg: number;
  worldUnitsPerMeter: number;
  lift: {
    name: string;
    type: string;
    rideSeconds?: number;
    rideTimeSource?: LinkedLiftRideSource;
    sourceId?: string;
    via?: Array<{ x: number; z: number }>;
    returnVia?: Array<{ x: number; z: number }>;
    baseX: number;
    baseZ: number;
    summitX: number;
    summitZ: number;
  };
  secondaryLifts?: BakedSecondaryLiftSpec[];
  landmarks?: BakedLandmarkSpec[];
  trails: BakedTrailSpec[];
  heightU16Base64: string;
}

export function isExploredArea(spec?: BakedSectorSpec): boolean {
  return spec?.podId.startsWith('network-') ?? false;
}
