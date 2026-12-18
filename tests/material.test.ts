import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyPalette,
  carryOverValues,
  decodeShare,
  defaultValues,
  encodeShare,
  hexToRgb,
  rgbToHex,
  sanitizeValues,
  uniformArrays,
} from '../src/material';
import type { GeneratedIndex, Manifest, RGB } from '../src/types';

const load = (id: string) => JSON.parse(readFileSync(new URL(`../src/generated/${id}.json`, import.meta.url), 'utf8')) as Manifest;
const index = JSON.parse(readFileSync(new URL('../src/generated/index.json', import.meta.url), 'utf8')) as GeneratedIndex;
const basket = load('basket-weave');
const running = load('running-bond');
const uneven = load('uneven');
const uni = (m: Manifest, id: string) => m.controls.find((c) => c.id === id)!.uniforms;

describe('values to Material Maker uniforms', () => {
  it('defaults reproduce Material Maker uniform defaults exactly', () => {
    const arrays = uniformArrays(basket, defaultValues(basket));
    for (const u of basket.uniforms) if (u.default) expect(arrays.get(u.name)).toEqual(u.default.map((x) => expect.closeTo(x, 5)));
  });

  it('writes floats, linked floats, grey gradient stops and colours', () => {
    const v = { ...defaultValues(basket), rows: 7, noiseScale: 9, brickRoughness: 0.25, metallic: 0.5 };
    const a = uniformArrays(basket, v);
    expect(a.get(uni(basket, 'rows')[0])).toEqual([7]);
    const [sx, sy] = uni(basket, 'noiseScale');
    expect([a.get(sx)![0], a.get(sy)![0]]).toEqual([9, 9]);
    const rough = a.get(uni(basket, 'brickRoughness')[0])!;
    expect(rough.slice(4, 7)).toEqual([0.25, 0.25, 0.25]); // stop 1
    expect(a.get(uni(basket, 'metallic')[0])!.slice(0, 3)).toEqual([0.5, 0.5, 0.5]);
  });

  it('keeps colours and seeds but resets layout when the pattern changes', () => {
    const prev = { ...defaultValues(basket), rows: 13, hue: 0.2, brickSeed: 42 };
    const next = carryOverValues(running, prev, ['layout']);
    expect(next.rows).toBe(running.controls.find((c) => c.id === 'rows')!.default);
    expect(next.hue).toBe(0.2);
    expect(next.brickSeed).toBe(42);
    expect('rows' in carryOverValues(uneven, prev, ['layout'])).toBe(false);
  });

  it('applies palette presets to the 6-stop brick gradient', () => {
    const moss = index.palettes.find((p) => p.id === 'moss')!;
    const v = applyPalette(basket, { ...defaultValues(basket), hue: 0.3 }, moss);
    expect((v.brickColours as RGB[]).map(rgbToHex)).toEqual(moss.brickColours);
    expect(v.hue).toBe(0);
  });

  it('round-trips share links and rejects junk', () => {
    const v = { ...defaultValues(basket), rows: 5, mortar: 0.0789 };
    const d = decodeShare(encodeShare('basket-weave', v))!;
    expect(d.variant).toBe('basket-weave');
    expect(d.values.rows).toBe(5);
    expect(d.values.mortar).toBeCloseTo(0.0789, 4);
    expect(decodeShare('%%%')).toBeNull();
  });

  it('sanitises shared values (unknown keys dropped, ranges clamped, shapes checked)', () => {
    const s = sanitizeValues(basket, { rows: 999, evil: 1, brickColours: [[1, 2]] as unknown as RGB[], brickSeed: 12.7 });
    expect(s.rows).toBe(16);
    expect('evil' in s).toBe(false);
    expect(s.brickColours).toEqual(defaultValues(basket).brickColours);
    expect(s.brickSeed).toBe(13);
  });

  it('converts colours both ways', () => {
    expect(rgbToHex(hexToRgb('#1c8f87'))).toBe('#1c8f87');
    expect(hexToRgb('#fff')).toEqual([1, 1, 1]);
  });
});
