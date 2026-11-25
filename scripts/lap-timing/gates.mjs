// Compare a recording and the engine on the same two gates of a mapped line.
// Coordinates and corridor width are meters. Time is elapsed seconds, including stops.
export function makeCourse(path, width, from = 0.1, to = 0.9) {
  const segments = [];
  let length = 0;
  for (let i = 1; i < path.length; i++) {
    const [x, y] = path[i - 1];
    const dx = path[i][0] - x, dy = path[i][1] - y;
    const span = Math.hypot(dx, dy);
    if (span === 0) continue;
    segments.push({ x, y, dx, dy, span, start: length });
    length += span;
  }
  const xs = path.map(p => p[0]), ys = path.map(p => p[1]);
  return { segments, start: from * length, end: to * length, width,
    bounds: [Math.min(...xs) - width, Math.min(...ys) - width, Math.max(...xs) + width, Math.max(...ys) + width] };
}

function along(course, x, y) {
  const [left, top, right, bottom] = course.bounds;
  if (x < left || y < top || x > right || y > bottom) return null;
  let best = course.width ** 2, at = null;
  for (const s of course.segments) {
    const u = Math.max(0, Math.min(1, ((x - s.x) * s.dx + (y - s.y) * s.dy) / (s.span * s.span)));
    const squared = (x - s.x - u * s.dx) ** 2 + (y - s.y - u * s.dy) ** 2;
    if (squared <= best) {
      best = squared;
      at = s.start + u * s.span;
    }
  }
  return at;
}

export function courseTimer(course) {
  let last, startTime, furthest, slowProgressSec = 0;
  return (x, y, time) => {
    const at = along(course, x, y);
    const connected = at !== null && last && time > last.time && time - last.time <= 15
      && Math.abs(at - last.at) < 35 * (time - last.time) + 12;
    if (!connected || (furthest !== undefined && at < furthest - 30)) {
      startTime = furthest = undefined;
      slowProgressSec = 0;
    }
    let result;
    if (connected) {
      const cross = gate => last.time + (time - last.time) * (gate - last.at) / (at - last.at);
      const advancing = at > last.at;
      if (advancing && last.at < course.start && at >= course.start) startTime = cross(course.start);
      if (startTime !== undefined) {
        const endTime = advancing && last.at < course.end && at >= course.end ? cross(course.end) : undefined;
        // Measure time spent advancing less than 1 m/s along the route. Turns
        // and traverses can count here even if the rider never came to a stop.
        if (at - last.at < time - last.time) {
          slowProgressSec += (endTime ?? time) - Math.max(last.time, startTime);
        }
        if (endTime !== undefined) {
          result = { start: startTime, seconds: endTime - startTime, slowProgressSec };
          startTime = furthest = undefined;
          slowProgressSec = 0;
        }
      }
    }
    if (startTime !== undefined) furthest = Math.max(furthest ?? at, at);
    last = at === null ? undefined : { at, time };
    return result;
  };
}
