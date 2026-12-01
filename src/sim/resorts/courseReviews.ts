// Reviews describe a signed course separately from the length of an imported line.
// Feature IDs keep a similar name on a different part of the mountain from matching.
const reviews: Record<string, { map: string; summits?: Record<string, string> }> = {
  'kr-phoenix-pyeongchang': {
    map: 'https://www.phoenixhnr.co.kr/static/pyeongchang/snowpark/slope-lift',
    summits: { '062ba7a80124b50dd6302d0a04b4f6e853573092': 'Montblanc · Gondola' },
  },
  'ikon-mnyp': {
    map: 'https://yongpyong.co.kr/eng/skiNboard/slopeMap.do',
  },
};

export const reviewedSummit = (resortId: string, liftId: string) => reviews[resortId]?.summits?.[liftId];
export const reviewedMapUrl = (resortId: string) => reviews[resortId]?.map;
