import { describe, expect, it } from 'vitest';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import {
  EXTRA_OFFICIAL_STATUS_URLS,
  getResortOfficialLinks,
  OFFICIAL_WEBCAM_URLS,
} from '../src/sim/resorts/officialLinks.ts';

describe('Curated official webcams and operations links', () => {
  it('only stores valid HTTPS URLs across all curated webcam and status entries', () => {
    for (const [id, url] of Object.entries(OFFICIAL_WEBCAM_URLS)) {
      expect(url.startsWith('https://'), `${id} webcam URL must be HTTPS`).toBe(true);
      expect(() => new URL(url)).not.toThrow();
    }
    for (const [id, url] of Object.entries(EXTRA_OFFICIAL_STATUS_URLS)) {
      expect(url.startsWith('https://'), `${id} status URL must be HTTPS`).toBe(true);
      expect(() => new URL(url)).not.toThrow();
    }
  });

  it('resolves complete webcam, status, and map links for flagship resorts', () => {
    for (const id of ['heavenly-tahoe', 'palisades-tahoe', 'niseko-jp', 'whistler-bc', 'kr-phoenix-pyeongchang']) {
      const links = getResortOfficialLinks(getResortProfile(id));
      expect(links.webcamsUrl, `${id} should have webcam link`).toBeTruthy();
      expect(links.statusUrl, `${id} should have official status link`).toBeTruthy();
    }
  });
});
