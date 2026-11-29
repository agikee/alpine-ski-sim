// Station archives may use fixed standard time even when resort clocks observe DST.
export function stationHourMs(stamp: unknown, utcOffsetHours: number): number {
  if (typeof stamp !== 'string' || !Number.isFinite(utcOffsetHours)) return NaN;
  const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):00$/.exec(stamp);
  if (!parts || Number(parts[4]) > 23) return NaN;
  const day = [parts[1], parts[2].padStart(2,'0'), parts[3].padStart(2,'0')].join('-');
  const wall = Date.parse(day + 'T' + parts[4].padStart(2,'0') + ':00:00Z');
  return Number.isFinite(wall) && new Date(wall).toISOString().startsWith(day + 'T')
    ? wall - utcOffsetHours * 3600000 : NaN;
}
