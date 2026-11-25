import { inflateSync } from 'node:zlib';

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgb(buf) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 2;
  const idatChunks = [];

  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format bitDepth=${bitDepth} colorType=${colorType}`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const pixels = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filterType = raw[rowStart];
    const dst = y * stride;
    const prevDst = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const filt = raw[rowStart + 1 + x];
      const a = x >= bpp ? pixels[dst + x - bpp] : 0;
      const b = y > 0 ? pixels[prevDst + x] : 0;
      const c = y > 0 && x >= bpp ? pixels[prevDst + x - bpp] : 0;
      let val = filt;
      if (filterType === 1) val = (filt + a) & 0xff;
      else if (filterType === 2) val = (filt + b) & 0xff;
      else if (filterType === 3) val = (filt + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (filt + paethPredictor(a, b, c)) & 0xff;
      pixels[dst + x] = val;
    }
  }

  return { width, height, bpp, pixels };
}

export class TerrariumSampler {
  constructor(zoom = 14) {
    this.zoom = zoom;
    this.cache = new Map();
  }

  latLonToTileFrac(lat, lon, z = this.zoom) {
    const n = 1 << z;
    const x = ((lon + 180) / 360) * n;
    const latRad = (lat * Math.PI) / 180;
    const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
    return { x, y, n };
  }

  async getTile(tx, ty, z = this.zoom) {
    const key = `${z}/${tx}/${ty}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`DEM tile HTTP ${res.status} for ${url}`);
    const arr = Buffer.from(await res.arrayBuffer());
    const decoded = decodePngRgb(arr);
    this.cache.set(key, decoded);
    return decoded;
  }

  async prefetchBbox(minLat, minLon, maxLat, maxLon) {
    const a = this.latLonToTileFrac(maxLat, minLon, this.zoom);
    const b = this.latLonToTileFrac(minLat, maxLon, this.zoom);
    const x0 = Math.floor(a.x) - 1;
    const x1 = Math.floor(b.x) + 1;
    const y0 = Math.floor(a.y) - 1;
    const y1 = Math.floor(b.y) + 1;
    const tasks = [];
    for (let tx = x0; tx <= x1; tx++) {
      for (let ty = y0; ty <= y1; ty++) {
        tasks.push(this.getTile(tx, ty, this.zoom));
      }
    }
    await Promise.all(tasks);
  }

  sampleElevM(lat, lon) {
    const { x, y } = this.latLonToTileFrac(lat, lon, this.zoom);
    const px = x * 256 - 0.5;
    const py = y * 256 - 0.5;
    const ix0 = Math.floor(px);
    const iy0 = Math.floor(py);
    const fx = px - ix0;
    const fy = py - iy0;

    const readGlobalPx = (gx, gy) => {
      const tx = Math.floor(gx / 256);
      const ty = Math.floor(gy / 256);
      const tile = this.cache.get(`${this.zoom}/${tx}/${ty}`);
      if (!tile) throw new Error(`Missing cached tile ${this.zoom}/${tx}/${ty}`);
      const lx = gx - tx * 256;
      const ly = gy - ty * 256;
      const idx = (ly * tile.width + lx) * tile.bpp;
      const r = tile.pixels[idx];
      const g = tile.pixels[idx + 1];
      const b = tile.pixels[idx + 2];
      return r * 256 + g + b / 256 - 32768;
    };

    const e00 = readGlobalPx(ix0, iy0);
    const e10 = readGlobalPx(ix0 + 1, iy0);
    const e01 = readGlobalPx(ix0, iy0 + 1);
    const e11 = readGlobalPx(ix0 + 1, iy0 + 1);
    const top = e00 + (e10 - e00) * fx;
    const bot = e01 + (e11 - e01) * fx;
    return top + (bot - top) * fy;
  }
}
