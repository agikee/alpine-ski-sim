export type LinkedLiftRideSource = 'recorded' | 'published' | 'nominal';

export interface LiftTiming {
  nominalRideSec: number;
  source: LinkedLiftRideSource | 'supplied' | 'estimated';
  seats?: number;
  capacityPerHour?: number;
  estimatedDispatchSec?: number;
}

// Canyon Express, Heavenly. See docs/lap-timing.md for GPS gates and chair capacity.
const canyonExpress: LiftTiming = { nominalRideSec: 275, source: 'recorded', seats: 4, capacityPerHour: 2600 };

// Effective travel speeds in m/s and time spent slowing at terminals.
const byType: Record<string, readonly [number, number]> = {
  gondola: [4.5, 15],
  mixed_lift: [4.2, 15],
  cable_car: [4, 25],
  funicular: [4, 25],
  railway: [4, 25],
  't-bar': [2, 0],
  'j-bar': [2, 0],
  platter: [2, 0],
  drag_lift: [2, 0],
  rope_tow: [1.5, 0],
  magic_carpet: [0.7, 0],
};

// Gross plausibility screen for unattributed map values. In particular, a
// long cable can still plausibly take twenty minutes or more.
export function acceptedLiftRideSec(seconds: number | undefined, cableMeters?: number, source?: LinkedLiftRideSource) {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  if (!source && cableMeters !== undefined && Number.isFinite(cableMeters) && cableMeters > 0) {
    const speed = cableMeters / seconds;
    if (speed < 0.25 || speed > 15) return undefined;
  }
  return seconds;
}

export function liftTiming(resortId: string, name: string, suppliedRideSec?: number, mapped?: {
  cableMeters: number;
  type: string;
  source?: LinkedLiftRideSource;
}): LiftTiming | undefined {
  if (resortId === 'heavenly-tahoe' && name === 'Canyon Express') return canyonExpress;
  const accepted = acceptedLiftRideSec(suppliedRideSec, mapped?.cableMeters, mapped?.source);
  if (accepted !== undefined) return { nominalRideSec: accepted, source: mapped?.source ?? 'supplied' };
  if (!mapped || !Number.isFinite(mapped.cableMeters) || mapped.cableMeters <= 0) return undefined;

  const { type, cableMeters } = mapped;
  const express = type === 'chair_lift' && /\b(?:express|high[- ]speed)\b/i.test(name);
  let seconds: number;
  if (Object.hasOwn(byType, type)) {
    const [speed, terminalSec] = byType[type];
    seconds = cableMeters / speed + terminalSec;
  } else if (express) {
    seconds = cableMeters / 4.2 + 12;
  } else {
    // Untyped chairs include both fixed-grip and detachable installations.
    // Keep short rides near fixed-grip speeds and raise the effective speed
    // gradually with distance so long lifts don't all behave like fixed grips.
    const slowerMeters = Math.min(500, cableMeters);
    seconds = slowerMeters / 2.6 + (cableMeters - slowerMeters) / 4.2 + 8;
  }
  const estimatedDispatchSec = type === 'chair_lift' ? 15 : type === 'gondola' || type === 'mixed_lift' ? 20 : undefined;
  return { nominalRideSec: Math.max(10, Math.round(seconds)), source: 'estimated', estimatedDispatchSec };
}
