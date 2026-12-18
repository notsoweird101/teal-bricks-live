import { crc32 as zlibCrc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodePng } from '../scripts/png-decode.mjs';
import { crc32, encodeGrey16, encodeRGB8 } from '../src/png';

describe('PNG encoder', () => {
  it('computes standard CRC-32', () => {
    const bytes = new TextEncoder().encode('IEND teal bricks');
    expect(crc32(bytes)).toBe(zlibCrc32(bytes));
  });

  it('round-trips 8-bit RGB', () => {
    const w = 5, h = 3;
    const rgba = new Uint8Array(w * h * 4).map((_, i) => (i * 37) % 256);
    const png = decodePng(Buffer.from(encodeRGB8(rgba, w, h)));
    expect([png.width, png.height, png.channels, png.depth]).toEqual([w, h, 3, 8]);
    for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) expect(Math.round(png.values[i * 3 + k] * 255)).toBe(rgba[i * 4 + k]);
  });

  it('round-trips 16-bit greyscale with clamping', () => {
    const w = 4, h = 2;
    const v = new Float32Array([0, 0.25, 0.5, 1, -1, 2, 0.123456, 0.999]);
    const png = decodePng(Buffer.from(encodeGrey16(v, w, h)));
    expect(png.depth).toBe(16);
    const expected = [0, 0.25, 0.5, 1, 0, 1, 0.123456, 0.999];
    expected.forEach((x, i) => expect(png.values[i]).toBeCloseTo(x, 4));
  });
});
