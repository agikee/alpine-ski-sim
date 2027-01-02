import { describe, it, expect } from 'vitest';
import { formatDisplaySectorName, formatDisplayTrailName } from '../src/sim/resorts/displayNames.ts';

describe('Display trail & sector name formatter', () => {
  it('strips verbose multi-language OSM ski-tour relation soup while keeping specific piste names', () => {
    const cortina =
      'Super8, Gebirgsjäger - Grande Guerra CCW, Gebirgsjäger-Skitour entgegen dem Uhrzeigersinn, First World War ski tour counterclockwise, Grande Guerra in senso antiorario, Gebirgsjäger - Grande Guerra CW, Gebirgsjäger-Skitour im Uhrzeigersinn, First World War ski tour clockwise, Grande Guerra in senso orario, Nuvolau → Gebirgsjäger - Grande Guerra CW, Gebirgsjäger-Skitour im Uhrzeigersinn, First World War ski tour clockwise, Grande Guerra in senso orario, Nuvolau';
    expect(formatDisplayTrailName(cortina)).toBe('Nuvolau');

    const verbier =
      'Mix → Etiértses, skitour: Arolla - Verbier, randonnée à ski: Arolla - Verbier, Route des Ruinettes → skitour: Arolla - Verbier, randonnée à ski: Arolla - Verbier, Les Profs → skitour: Arolla - Verbier, randonnée à ski: Arolla - Verbier, Combe → skitour: Arolla - Verbier, randonnée à ski: Arolla - Verbier';
    expect(formatDisplayTrailName(verbier)).toBe('Mix → … → Combe');

    const arabba =
      'Sellaronda Arancione, Sellaronda orange → Sellaronda Arancione, Sellaronda orange, Salere → Fodoma → Sellaronda Arancione, Sellaronda orange, Portados';
    expect(formatDisplayTrailName(arabba)).toBe('Salere → Fodoma → Portados');
  });

  it('deduplicates bilingual aliases and repeated chain segments', () => {
    expect(formatDisplayTrailName('Drei Zinnen 41a - Tre Cime 41a, Drei Zinnen 41a, Tre Cime 41a')).toBe(
      'Drei Zinnen 41a',
    );
    expect(formatDisplayTrailName('Grün → Hoppelweg, Grün → Hoppelweg → Platti Standard → Zammermoos - St. Anton')).toBe(
      'Grün → … → Zammermoos - St. Anton',
    );
    expect(formatDisplayTrailName('True Blue → Lower True Blue → Supertrail → Supertrail, Lower Village Trail')).toBe(
      'True Blue → Lower True Blue → Supertrail',
    );
  });

  it('preserves clean resort trail and sector names unchanged', () => {
    expect(formatDisplayTrailName('Ridge Run')).toBe('Ridge Run');
    expect(formatDisplayTrailName('Super to Sennoki')).toBe('Super to Sennoki');
    expect(formatDisplaySectorName('Grand Hirafu · Ace Gondola')).toBe('Grand Hirafu · Ace Gondola');
    expect(formatDisplaySectorName('Canyon & Ridge Sector')).toBe('Canyon & Ridge Sector');
  });

  it('strips unnamed lift prefixes and simplifies bilingual Korean/English OSM labels', () => {
    expect(formatDisplaySectorName('Unnamed chair lift · Techno')).toBe('Techno');
    expect(formatDisplaySectorName('팔콘리프트 · 듀크(중급), Duke → 도도(초급), Dodo')).toBe('팔콘리프트 · Duke → Dodo');
    expect(formatDisplaySectorName('크루저, Cruiser · 레이더스 하단 → 루키힐')).toBe('Cruiser · 레이더스 하단 → 루키힐');
    expect(formatDisplaySectorName('Green Valley · Green Valley')).toBe('Green Valley · Green Valley');
  });
});
