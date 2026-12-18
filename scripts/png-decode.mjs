// Small PNG decoder for tests (8/16-bit, grey/RGB/RGBA, all five row filters).
import { inflateSync } from 'node:zlib';

export function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((b, i) => buf[i] === b)) throw new Error('not a PNG');
  let o = 8;
  let width = 0, height = 0, depth = 0, type = 0;
  const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o);
    const kind = buf.toString('ascii', o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    if (kind === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      if (data[12] !== 0) throw new Error('interlaced PNG not supported');
    } else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    o += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (!channels || (depth !== 8 && depth !== 16)) throw new Error(`unsupported PNG type ${type}/${depth}`);
  const bpp = channels * (depth / 8);
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = out.subarray(y * stride, (y + 1) * stride);
    const up = y ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= bpp ? up[x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[x] = v & 255;
    }
  }
  // Normalise to floats 0..1 per channel.
  const n = width * height * channels;
  const values = new Float32Array(n);
  for (let i = 0; i < n; i++) values[i] = depth === 16 ? out.readUInt16BE(i * 2) / 65535 : out[i] / 255;
  return { width, height, channels, depth, values };
}

/** Mean absolute difference (0..255 scale) over the RGB channels, plus outlier share. */
export function compareRgb(a, b, threshold = 8) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('size mismatch');
  const n = a.width * a.height;
  let sum = 0;
  let worse = 0;
  let max = 0;
  for (let i = 0; i < n; i++) {
    let px = 0;
    for (let k = 0; k < 3; k++) {
      const d = Math.abs(a.values[i * a.channels + k] - b.values[i * b.channels + k]) * 255;
      sum += d;
      px = Math.max(px, d);
    }
    if (px > threshold) worse++;
    max = Math.max(max, px);
  }
  return { meanAbs: sum / (n * 3), maxAbs: max, overThreshold: worse / n };
}
