import { describe, expect, it } from 'vitest';
import { applyCompareShareParams, parseSimUrlState } from '../src/sim/urlState.ts';

describe('compare URL state', () => {
  it('parses valid compare, horizon, and pass parameters case-insensitively', () => {
    expect(parseSimUrlState('?resort=heavenly-tahoe&compare=lake_tahoe&horizon=5day&pass=epic')).toMatchObject({
      resort: 'heavenly-tahoe',
      compare: 'lake_tahoe',
      horizon: '5day',
      pass: 'Epic',
    });
    expect(parseSimUrlState('?compare=saved&horizon=5day&pass=IKON')).toMatchObject({
      compare: 'saved',
      horizon: '5day',
      pass: 'Ikon',
    });
  });

  it('ignores invalid compare, horizon, and pass values safely', () => {
    const parsed = parseSimUrlState('?resort=heavenly-tahoe&compare=bad!value&horizon=30day&pass=indy');
    expect(parsed.resort).toBe('heavenly-tahoe');
    expect(parsed.compare).toBeUndefined();
    expect(parsed.horizon).toBeUndefined();
    expect(parsed.pass).toBeUndefined();
  });

  it('round-trips region Today, Tomorrow + Ikon, 5-Day + Epic, and saved watchlist share URLs', () => {
    const todayUrl = applyCompareShareParams(
      new URL('https://snow.test/?resort=heavenly-tahoe&area=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
      { compare: 'lake_tahoe', winnerResortId: 'kirkwood-tahoe' },
    );
    expect(todayUrl.searchParams.get('area')).toBeNull();
    expect(todayUrl.searchParams.get('horizon')).toBeNull();
    expect(todayUrl.searchParams.get('pass')).toBeNull();
    expect(parseSimUrlState(todayUrl.search)).toMatchObject({
      resort: 'kirkwood-tahoe',
      compare: 'lake_tahoe',
    });

    const tomorrowIkon = applyCompareShareParams(
      new URL('https://snow.test/?resort=heavenly-tahoe&day=tomorrow&hour=10'),
      { compare: 'lake_tahoe', winnerResortId: 'palisades-tahoe', pass: 'Ikon' },
    );
    expect(parseSimUrlState(tomorrowIkon.search)).toMatchObject({
      resort: 'palisades-tahoe',
      compare: 'lake_tahoe',
      day: 'tomorrow',
      hour: 10,
      pass: 'Ikon',
    });

    const fiveDayEpic = applyCompareShareParams(
      new URL('https://snow.test/?resort=heavenly-tahoe&day=tomorrow&hour=11.5&area=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
      { compare: 'lake_tahoe', winnerResortId: 'heavenly-tahoe', horizon: '5day', pass: 'Epic' },
    );
    expect(fiveDayEpic.searchParams.get('day')).toBeNull();
    expect(fiveDayEpic.searchParams.get('hour')).toBeNull();
    expect(fiveDayEpic.searchParams.get('area')).toBeNull();
    expect(parseSimUrlState(fiveDayEpic.search)).toMatchObject({
      resort: 'heavenly-tahoe',
      compare: 'lake_tahoe',
      horizon: '5day',
      pass: 'Epic',
    });

    const savedFiveDay = applyCompareShareParams(
      new URL('https://snow.test/?resort=heavenly-tahoe&pass=Epic&day=tomorrow'),
      { compare: 'saved', horizon: '5day' },
    );
    expect(savedFiveDay.searchParams.get('pass')).toBeNull();
    expect(parseSimUrlState(savedFiveDay.search)).toMatchObject({
      resort: 'heavenly-tahoe',
      compare: 'saved',
      horizon: '5day',
    });
  });
});
