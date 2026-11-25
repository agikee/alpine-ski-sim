// Canyon Express, Heavenly. See docs/lap-timing.md for GPS gates, dates and the
// resort's equipment inventory. A lift with the same name at Mammoth is different.
export interface LiftTiming {
  nominalRideSec: number;
  seats?: number;
  capacityPerHour?: number;
}

const canyonExpress: LiftTiming = { nominalRideSec: 275, seats: 4, capacityPerHour: 2600 };

export function liftTiming(resortId: string, name: string, publishedRideSec?: number): LiftTiming | undefined {
  if (resortId === 'heavenly-tahoe' && name === 'Canyon Express') return canyonExpress;
  if (publishedRideSec !== undefined) return { nominalRideSec: publishedRideSec };
}
