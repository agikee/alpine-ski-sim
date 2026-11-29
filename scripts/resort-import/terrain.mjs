import { TerrariumSampler } from '../terrain-dem.mjs';

export const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';

export async function buildTerrariumGrid(network, { zoom = 13, step = 32, margin = 768 } = {}) {
  const [west, north] = network.origin;
  const [width, height] = network.size;
  const dem = new TerrariumSampler(zoom);
  const cols = Math.ceil((width + 2 * margin) / step) + 1;
  const rows = Math.ceil((height + 2 * margin) / step) + 1;
  const lat = y => north - (y * step - margin) / 111195;
  const lon = x => west + (x * step - margin) / network.metersPerDegreeLon;
  await dem.prefetchBbox(lat(rows - 1), lon(0), lat(0), lon(cols - 1));
  const elevations = Buffer.alloc(cols * rows * 2);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      elevations.writeInt16LE(Math.round(dem.sampleElevM(lat(y), lon(x))), 2 * (cols * y + x));
    }
  }
  return { origin: network.origin, cols, rows, step, margin, elevations: elevations.toString('base64') };
}
