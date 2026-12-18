import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applySettings, applyValues, applyVariant, findNode, setExportSize } from '../shared/ptex.mjs';
import type { ControlsSpec, Manifest } from '../src/types';

const ptexText = readFileSync(new URL('../material-maker/teal_bricks.ptex', import.meta.url), 'utf8');
const spec = JSON.parse(readFileSync(new URL('../material-maker/controls.json', import.meta.url), 'utf8')) as ControlsSpec;
const manifest = JSON.parse(readFileSync(new URL('../src/generated/running-bond.json', import.meta.url), 'utf8')) as Manifest;
const fresh = () => JSON.parse(ptexText);

describe('ptex editing', () => {
  it('finds nested nodes by path', () => {
    const p = fresh();
    expect(findNode(p, 'graph/Bricks')?.type).toBe('bricks');
    expect(findNode(p, 'graph/missing')).toBeNull();
  });

  it('applies a pattern configuration like the Pattern control in Material Maker', () => {
    const p = applyVariant(fresh(), spec, 2); // Running bond 1
    const bricks = findNode(p, 'graph/Bricks')!;
    expect(bricks.parameters).toMatchObject({ pattern: 0, rows: 8, columns: 4, repeat: 1 });
    expect(findNode(p, 'graph')!.parameters!.param0).toBe(2);
    expect(findNode(p, 'graph/gen_parameters')!.parameters!.param0).toBe(2);
  });

  it('writes control values to the nodes and remote parameters Material Maker reads', () => {
    const p = applyVariant(fresh(), spec, 2);
    applyValues(p, manifest, {
      rows: 6,
      hue: 0.25,
      saturation: 1.5,
      normalStrength: 2,
      noiseScale: 8,
      brickRoughness: 0.4,
      metallic: 0.3,
      brickSeed: 1000,
      brickColours: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
        [1, 1, 0],
        [0, 1, 1],
        [1, 0, 1],
      ],
    });
    expect(findNode(p, 'graph/Bricks')!.parameters!.rows).toBe(6);
    // Hue/saturation live on the "_2_2" remote (it overrides adjust_hsv_0 on load).
    expect(findNode(p, '_2_2')!.parameters).toMatchObject({ param1: 0.25, param2: 1.5 });
    expect(findNode(p, 'adjust_hsv_0')!.parameters).toMatchObject({ hue: 0.25, saturation: 1.5 });
    expect(findNode(p, 'normal_map_2')!.parameters!.param1).toBe(2);
    expect(findNode(p, 'Perlin')!.parameters).toMatchObject({ scale_x: 8, scale_y: 8 });
    expect(findNode(p, 'colorize_4')!.parameters!.gradient.points[1]).toMatchObject({ r: 0.4, g: 0.4, b: 0.4 });
    expect(findNode(p, 'uniform_0')!.parameters!.color).toMatchObject({ r: 0.3, g: 0.3, b: 0.3 });
    expect(findNode(p, 'colorize_1')!.parameters!.gradient.points[2]).toMatchObject({ r: 0, g: 0, b: 1 });
    // Uniform seed = node seed + graph seed (53993).
    expect(findNode(p, 'graph/Bricks')!.seed).toBe(1000 - 53993);
  });

  it('keeps edited layout values when Material Maker re-applies the Pattern configuration', () => {
    const p = applySettings(fresh(), spec, manifest, { rows: 6, columns: 3 });
    const widget = findNode(p, 'graph/gen_parameters')!.widgets.find((w: { name: string }) => w.name === 'param0');
    const running = Object.values(widget.configurations)[2] as { node: string; widget: string; value: number }[];
    expect(running.find((e) => e.widget === 'rows')!.value).toBe(6);
    expect(running.find((e) => e.widget === 'columns')!.value).toBe(3);
    expect(running.find((e) => e.widget === 'pattern')!.value).toBe(0);
  });

  it('ignores values for controls the pattern does not have', () => {
    const p = fresh();
    expect(() => applyValues(p, manifest, { voronoiScale: 3 })).not.toThrow();
  });

  it('sets the export resolution as log2', () => {
    const p = setExportSize(fresh(), 1024);
    expect(p.nodes!.find((n) => n.type === 'material')!.parameters!.size).toBe(10);
  });
});
