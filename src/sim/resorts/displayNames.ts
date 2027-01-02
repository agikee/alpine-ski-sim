const TOUR_RELATION_RE =
  /^(?:skitour:|randonnée\s+à\s+ski:|gebirgsjäger\b|first\s+world\s+war\s+ski\s+tour\b|grande\s+guerra\b|sellaronda\b|giro\s+delle\s+cime\b|super8\b)/i;

const GENERIC_UNNAMED_RE = /^unnamed\s+mapped\s+(?:run|piste|trail|lift)$/i;

const NON_LATIN_RE = /[^\u0000-\u024F\u1E00-\u1EFF]/;
const HAS_LATIN_LETTER_RE = /[A-Za-z]/;

function normKey(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function cleanCommaSegment(segment: string, allowTourFallback: boolean): string {
  const parts = segment
    .split(/,\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';

  const nonTour = parts.filter((p) => !TOUR_RELATION_RE.test(p));
  if (nonTour.length === 0 && !allowTourFallback) return '';
  const pool = nonTour.length > 0 ? nonTour : [parts[0]];

  // Drop redundant bilingual/composite duplicates when a shorter specific name is already listed
  const deduped: string[] = [];
  for (const raw of pool) {
    const k = normKey(raw);
    if (!k) continue;
    if (deduped.some((existing) => normKey(existing) === k)) continue;
    deduped.push(raw);
  }
  if (deduped.length <= 1) return deduped[0] ?? pool[0];

  // If one token is literally "A - B" and both A and B appear separately, keep the concise first local name
  const first = deduped[0];
  const restContainParts =
    first.includes(' - ') &&
    first
      .split(' - ')
      .map((p) => normKey(p))
      .every((partKey) => deduped.slice(1).some((d) => normKey(d) === partKey));
  if (restContainParts) {
    return deduped[1];
  }

  // When OSM joins a local non-Latin alias with an English/Latin alias (e.g. "듀크(중급), Duke"),
  // prefer the clean Latin alias for scannability in the English HUD.
  const hasNonLatin = deduped.some((d) => NON_LATIN_RE.test(d));
  if (hasNonLatin) {
    const pureLatin = deduped.find((d) => HAS_LATIN_LETTER_RE.test(d) && !NON_LATIN_RE.test(d));
    if (pureLatin) return pureLatin;
  }

  // Prefer the cleanest single specific run name when multiple aliases are comma-joined
  if (deduped.length === 2) {
    const a = normKey(deduped[0]);
    const b = normKey(deduped[1]);
    if (a.includes(b)) return deduped[1];
    if (b.includes(a)) return deduped[0];
  }
  return deduped[0];
}

/**
 * Cleans verbose OpenStreetMap relation soup and duplicated segment chains for HUD display
 * without mutating underlying sector/trail IDs or operator feed bindings.
 */
export function formatDisplayTrailName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return '';

  const rawSegments = trimmed
    .split(/\s*→\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const cleaned: string[] = [];
  for (const seg of rawSegments) {
    const c = cleanCommaSegment(seg, false);
    if (!c) continue;
    if (GENERIC_UNNAMED_RE.test(c) && rawSegments.length > 1) continue;
    const key = normKey(c);
    if (cleaned.length > 0 && normKey(cleaned[cleaned.length - 1]) === key) continue;
    // Also avoid duplicating an earlier segment immediately inside a short cycle
    if (cleaned.some((prev) => normKey(prev) === key)) continue;
    cleaned.push(c);
  }

  if (cleaned.length === 0) return cleanCommaSegment(rawSegments[0] ?? trimmed, true) || trimmed;
  if (cleaned.length === 1) return cleaned[0];

  const joined = cleaned.join(' → ');
  if (cleaned.length <= 3 && joined.length <= 44) return joined;

  // Compact long multi-segment chains cleanly to "Start → … → Finish"
  const compact = `${cleaned[0]} → … → ${cleaned[cleaned.length - 1]}`;
  if (compact.length < joined.length) return compact;
  return joined;
}

const UNNAMED_LIFT_PREFIX_RE =
  /^unnamed\s+(?:chair\s*lift|drag\s*lift|t-bar|platter|rope\s*tow|magic\s*carpet|gondola|cable\s*car|mapped\s+lift|lift)\s*·\s*/i;

/**
 * Formats a lift/sector pod header cleanly (handling "Lift · Trail" composites and OSM relation names).
 */
export function formatDisplaySectorName(rawName: string): string {
  const trimmed = rawName.trim().replace(UNNAMED_LIFT_PREFIX_RE, '');
  if (!trimmed) return '';
  if (trimmed.includes(' · ')) {
    const [left, ...rest] = trimmed.split(' · ');
    const leftClean = formatDisplayTrailName(left);
    const rightClean = formatDisplayTrailName(rest.join(' · '));
    if (!leftClean || /^unnamed\s+(?:chair\s*lift|drag\s*lift|t-bar|platter|rope\s*tow|magic\s*carpet|gondola|cable\s*car|mapped\s+lift|lift)$/i.test(leftClean)) {
      return rightClean;
    }
    return rightClean ? `${leftClean} · ${rightClean}` : leftClean;
  }
  return formatDisplayTrailName(trimmed);
}
