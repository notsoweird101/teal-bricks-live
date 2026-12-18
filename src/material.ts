// Pure (DOM/WebGL-free) logic: control values <-> Material Maker uniforms.
import type { Control, Manifest, Palette, RGB, Value, Values } from './types';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function defaultValues(m: Manifest): Values {
  const out: Values = {};
  for (const c of m.controls) out[c.id] = clone(c.default);
  return out;
}

/**
 * Values for a newly loaded manifest. Controls that exist in both keep the
 * previous value, except groups listed in `resetGroups` (e.g. layout, because
 * each brick pattern has its own natural rows/columns).
 */
export function carryOverValues(next: Manifest, prev: Values, resetGroups: string[] = []): Values {
  const out = defaultValues(next);
  for (const c of next.controls) {
    if (resetGroups.includes(c.group) || !(c.id in prev)) continue;
    const p = prev[c.id];
    if (c.kind === 'gradientColours') {
      const d = c.default as RGB[];
      if (Array.isArray(p) && p.length === d.length) out[c.id] = clone(p);
    } else if (typeof p === 'number') {
      out[c.id] = p;
    }
  }
  return out;
}

/** Flat numeric arrays for every uniform: Material Maker defaults overridden by controls. */
export function uniformArrays(m: Manifest, values: Values): Map<string, number[]> {
  const arrays = new Map<string, number[]>();
  for (const u of m.uniforms) if (u.default) arrays.set(u.name, u.default.slice());
  for (const c of m.controls) {
    const v = values[c.id];
    if (v === undefined) continue;
    writeControl(arrays, c, v);
  }
  return arrays;
}

function writeControl(arrays: Map<string, number[]>, c: Control, v: Value) {
  for (const name of c.uniforms) {
    const a = arrays.get(name);
    if (!a) continue;
    switch (c.kind) {
      case 'float':
      case 'seed':
        a[0] = v as number;
        break;
      case 'colourGrey':
        a[0] = a[1] = a[2] = v as number;
        break;
      case 'gradientGrey': {
        const i = (c.index ?? 0) * 4;
        a[i] = a[i + 1] = a[i + 2] = v as number;
        break;
      }
      case 'gradientColours':
        (v as RGB[]).forEach((rgb, i) => {
          a[i * 4] = rgb[0];
          a[i * 4 + 1] = rgb[1];
          a[i * 4 + 2] = rgb[2];
        });
        break;
    }
  }
}

export function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(rgb: RGB): string {
  return '#' + rgb.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
}

/** Apply a palette preset's gradient colours (only where the stop counts match). */
export function applyPalette(m: Manifest, values: Values, palette: Palette): Values {
  const out = clone(values);
  for (const key of ['brickColours', 'mortarColours'] as const) {
    const c = m.controls.find((x) => x.id === key);
    const cols = palette[key];
    if (!c || !cols || (c.default as RGB[]).length !== cols.length) continue;
    out[key] = cols.map(hexToRgb);
  }
  if ('hue' in out) out.hue = 0;
  return out;
}

export function randomSeed(rand: () => number = Math.random): number {
  return Math.floor(rand() * 100000);
}

/** Compact, URL-safe share state: pattern id + values. */
export function encodeShare(variant: string, values: Values): string {
  const json = JSON.stringify({ v: variant, x: roundValues(values) });
  return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeShare(s: string): { variant: string; values: Values } | null {
  try {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(escape(atob(b64 + '==='.slice((b64.length + 3) % 4))));
    const o = JSON.parse(json);
    if (typeof o?.v !== 'string' || typeof o?.x !== 'object') return null;
    return { variant: o.v, values: o.x };
  } catch {
    return null;
  }
}

function roundValues(values: Values): Values {
  const r = (x: number) => Math.round(x * 10000) / 10000;
  const out: Values = {};
  for (const [k, v] of Object.entries(values)) out[k] = typeof v === 'number' ? r(v) : (v.map((c) => c.map(r)) as RGB[]);
  return out;
}

/** Only keep shared values that belong to known controls and have the right shape. */
export function sanitizeValues(m: Manifest, input: Values): Values {
  const out = defaultValues(m);
  for (const c of m.controls) {
    const v = input[c.id];
    if (c.kind === 'gradientColours') {
      const d = c.default as RGB[];
      if (Array.isArray(v) && v.length === d.length && v.every((x) => Array.isArray(x) && x.length === 3 && x.every(Number.isFinite)))
        out[c.id] = v as RGB[];
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[c.id] = c.kind === 'seed' ? Math.round(v) : clamp(v, c.min ?? -Infinity, c.max ?? Infinity);
    }
  }
  return out;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
