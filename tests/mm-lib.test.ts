import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildManifest, parseLiveGlsl, toWebGLChunk } from '../scripts/mm-lib.mjs';
import { applyVariant } from '../shared/ptex.mjs';
import type { ControlsSpec, Manifest } from '../src/types';

const raw = readFileSync(new URL('./fixtures/teal_bricks.mm.glsl', import.meta.url), 'utf8');
const ptexText = readFileSync(new URL('../material-maker/teal_bricks.ptex', import.meta.url), 'utf8');
const spec = JSON.parse(readFileSync(new URL('../material-maker/controls.json', import.meta.url), 'utf8')) as ControlsSpec;

describe('parseLiveGlsl (real Material Maker 1.8 export)', () => {
  const parsed = parseLiveGlsl(raw) as any;

  it('reads the header Material Maker filled in', () => {
    expect(parsed.header.material).toBe('teal_bricks');
    expect(parsed.header.connected).toMatchObject({ albedo: true, normal: true, depth: true, emission: false, opacity: false });
    expect(parsed.header.params.size).toEqual([11]);
  });

  it('finds every uniform with its default, including gradient arrays', () => {
    expect(parsed.uniforms).toHaveLength(44);
    const col = parsed.uniforms.find((u: { name: string; length: number | null }) => u.name.endsWith('_gradient_col') && u.length === 6);
    expect(col.type).toBe('vec4');
    expect(col.default).toHaveLength(24);
    expect(col.default.slice(0, 4)).toEqual([0.02, 0.200000003, 0.209999993, 1]);
    expect(parsed.samplers).toEqual([]);
  });

  it('maps Material Maker node paths to generated ids', () => {
    expect(parsed.nodes['graph/Bricks']).toMatch(/^o\d+$/);
    expect(parsed.nodes['normal_map_2/edge_detect_1']).toMatch(/^o\d+$/);
    expect(parsed.nodes.__material__).toMatch(/^o\d+$/);
  });

  it('produces GLSL ES 3.00 without uniform initialisers', () => {
    const chunk = toWebGLChunk(parsed);
    expect(chunk).not.toMatch(/^uniform[^;]*=/m);
    expect(chunk).toContain('vec3 mm_albedo(vec2 uv)');
    expect(chunk).toContain('float mm_depth(vec2 uv)');
    expect(chunk).toContain('uniform float mm_seed_variation;');
  });

  it('refuses graphs that still need buffers', () => {
    const buffered = raw.replace('// MM_END_DEFINITIONS', 'uniform sampler2D o1_tex;\n// MM_END_DEFINITIONS');
    expect(() => toWebGLChunk(parseLiveGlsl(buffered))).toThrow(/Buffer/);
  });

  it('builds a manifest whose controls point at real uniforms', () => {
    const ptex = applyVariant(JSON.parse(ptexText), spec, 0);
    const m = buildManifest({ parsed, ptex, spec, variant: spec.variants.options[0], materialMakerVersion: '1.8' }) as Manifest;
    const names = new Set(m.uniforms.map((u) => u.name));
    for (const c of m.controls) for (const u of c.uniforms) expect(names.has(u)).toBe(true);
    const byId = Object.fromEntries(m.controls.map((c) => [c.id, c]));
    expect(byId.rows.default).toBe(2);
    expect(byId.normalStrength.default).toBeCloseTo(1.02);
    expect(byId.brickColours.default).toHaveLength(6);
    // Seeds: Material Maker adds the parent graph seed (53993) to Bricks' own (25770).
    expect(byId.brickSeed.default).toBe(79763);
    expect(byId.brickSeed.seedOffset).toBe(53993);
    expect(m.unavailableControls).toEqual(['voronoiScale', 'voronoiSeed']);
  });
});
