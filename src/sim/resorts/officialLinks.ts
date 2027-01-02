import { resortStatusPage } from './importedResorts.ts';
import type { ResortProfile } from '../types.ts';

export interface ResortOfficialLinks {
  webcamsUrl?: string;
  statusUrl?: string;
  trailMapUrl?: string;
}

/**
 * Verified official resort webcam / snow-stake pages for flagship comparison resorts.
 * Links open in a new tab with rel="noopener noreferrer" so skiers can visually cross-check
 * live snow stakes, base visibility, and lift lines alongside our 3D weather simulation.
 */
export const OFFICIAL_WEBCAM_URLS: Readonly<Record<string, string>> = {
  // Lake Tahoe & Eastern Sierra
  'heavenly-tahoe': 'https://www.skiheavenly.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'palisades-tahoe': 'https://www.palisadestahoe.com/mountain-information/webcams',
  'kirkwood-tahoe': 'https://www.kirkwood.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'northstar-tahoe': 'https://www.northstarcalifornia.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'mammoth-ca': 'https://www.mammothmountain.com/on-the-mountain/mammoth-webcam',
  'june-ca': 'https://www.junemountain.com/on-the-mountain/june-webcam',
  // Colorado
  'epic-vail-co': 'https://www.vail.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'epic-breckenridge-co': 'https://www.breckenridge.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'epic-keystone-co': 'https://www.keystoneresort.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'epic-beaver-creek-co': 'https://www.beavercreek.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'epic-crested-butte-co': 'https://www.skicb.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'ikon-wp': 'https://www.winterparkresort.com/the-mountain/mountain-cams',
  'ikon-aba': 'https://www.arapahoebasin.com/the-mountain/webcams/',
  'ikon-cop': 'https://www.coppercolorado.com/the-mountain/webcams',
  'ikon-sb': 'https://www.steamboat.com/the-mountain/live-cams',
  'ikon-asn-ajax': 'https://www.aspensnowmass.com/four-mountains/aspen-mountain/mountain-cams',
  'ikon-asn-hil': 'https://www.aspensnowmass.com/four-mountains/aspen-highlands/mountain-cams',
  'ikon-asn-btm': 'https://www.aspensnowmass.com/four-mountains/buttermilk/mountain-cams',
  'ikon-asn-sm': 'https://www.aspensnowmass.com/four-mountains/snowmass/mountain-cams',
  // Utah
  'epic-park-city-ut': 'https://www.parkcitymountain.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'ikon-alt': 'https://www.alta.com/weather#webcams',
  'ikon-swb': 'https://www.snowbird.com/mountain-report/#webcams',
  'ikon-bri': 'https://www.brightonresort.com/conditions#webcams',
  'ikon-sol': 'https://www.solitudemountain.com/mountain-and-village/conditions-and-maps/webcams',
  // BC Coast
  'whistler-bc': 'https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/mountain-cams.aspx',
  'cypress-bc': 'https://www.cypressmountain.com/mountain-cams',
  // Hokkaido, Japan
  'niseko-jp': 'https://www.niseko.ne.jp/en/livecamera/',
  'rusutsu-jp': 'https://rusutsu.com/en/live-cameras/',
  'furano-jp': 'https://www.princehotels.com/en/ski/furano/',
  // Pyeongchang & Gangwon, South Korea
  'kr-phoenix-pyeongchang': 'https://phoenixhnr.co.kr/static/pyeongchang/snowpark/webcam',
  'ikon-mnyp': 'https://www.yongpyong.co.kr/kor/skiNboard/webcam.do',
  'kr-high1': 'https://www.high1.com/ski/webcam.do',
  'kr-welli-hilli-park': 'https://www.wellihillipark.com/sub3/ski/webcam.asp',
  'kr-vivaldi-park': 'https://www.sonohotelsresorts.com/daemyung.vp.skiworld.04_02.ds/dmparse.dm',
  // Swiss & French Alps
  'epic-verbier-ch': 'https://verbier4vallees.ch/en/useful-information/webcams',
  'ikon-zer': 'https://www.matterhornparadise.ch/en/information/webcams',
  'ikon-stmz': 'https://www.engadin.ch/en/webcams/',
  'epic-andermatt-sedrun-ur': 'https://www.andermatt-sedrun-disentis.ch/en/live/webcams',
  'epic-val-thorens-fr': 'https://www.valthorens.com/en/live/webcams/',
  'epic-courchevel-fr': 'https://courchevel.com/en/webcams/',
  'epic-meribel-fr': 'https://www.meribel.net/en/live/webcams/',
  'ikon-cha-grands-montets': 'https://www.chamonix.com/webcams',
};

/**
 * Fallback official status pages for flagship resorts whose imported record lacks an automated ops URL.
 */
export const EXTRA_OFFICIAL_STATUS_URLS: Readonly<Record<string, string>> = {
  'palisades-tahoe': 'https://www.palisadestahoe.com/mountain-information/mountain-report',
  'cypress-bc': 'https://www.cypressmountain.com/downhill-conditions',
  'kr-phoenix-pyeongchang': 'https://www.phoenixhnr.co.kr/static/pyeongchang/snowpark/slope-lift',
  'ikon-mnyp': 'https://www.yongpyong.co.kr/eng/skiNboard/slopeStatus.do',
  'kr-high1': 'https://www.high1.com/ski/slopeStatus.do',
  'ikon-wp': 'https://www.winterparkresort.com/the-mountain/mountain-report',
  'ikon-aba': 'https://www.arapahoebasin.com/snow-report/',
  'ikon-bri': 'https://www.brightonresort.com/conditions',
  'ikon-sol': 'https://www.solitudemountain.com/mountain-and-village/conditions-and-maps',
  'epic-verbier-ch': 'https://verbier4vallees.ch/en/useful-information/live-info',
  'ikon-zer': 'https://www.matterhornparadise.ch/en/information/lifts-and-pistes',
  'epic-val-thorens-fr': 'https://www.valthorens.com/en/live/lifts-and-slopes/',
};

export function getResortOfficialLinks(resort: Pick<ResortProfile, 'id' | 'officialTrailMapUrl'>): ResortOfficialLinks {
  const webcamsUrl = OFFICIAL_WEBCAM_URLS[resort.id];
  const statusUrl = resortStatusPage(resort.id) ?? EXTRA_OFFICIAL_STATUS_URLS[resort.id];
  const trailMapUrl = resort.officialTrailMapUrl;
  return {
    ...(webcamsUrl ? { webcamsUrl } : {}),
    ...(statusUrl ? { statusUrl } : {}),
    ...(trailMapUrl ? { trailMapUrl } : {}),
  };
}
