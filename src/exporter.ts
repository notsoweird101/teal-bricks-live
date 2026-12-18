// Packs baked maps into a Blender-ready ZIP (same file names as Material
// Maker's Blender export, so Node Wrangler's Ctrl+Shift+T picks them up).
import { strToU8, zipSync, type Zippable } from 'fflate';
import { applySettings } from '../shared/ptex.mjs';
import type { BakedMaps } from './baker';
import { encodeGrey16, encodeRGB8 } from './png';
import type { ControlsSpec, Manifest, Values } from './types';
import BLENDER_SCRIPT from './blender/load_in_blender.py?raw';

export interface ZipInput {
  name: string;
  maps: BakedMaps;
  manifest: Manifest;
  values: Values;
  /** Pristine teal_bricks.ptex text; settings are written into a copy. */
  ptexText: string;
  spec: Pick<ControlsSpec, 'variants'>;
  /** The live graph from the bridge already has its pattern; skip applyVariant. */
  applyPattern: boolean;
}

export function ptexWithValues(input: Pick<ZipInput, 'ptexText' | 'spec' | 'manifest' | 'values' | 'applyPattern'>): string {
  const ptex = applySettings(JSON.parse(input.ptexText), input.spec, input.manifest, input.values, { applyPattern: input.applyPattern });
  return JSON.stringify(ptex, null, '\t');
}

export function buildBlenderZip(input: ZipInput): Uint8Array {
  const { name, maps } = input;
  const s = maps.size;
  const files: Zippable = {
    [`${name}_albedo.png`]: [encodeRGB8(maps.albedo, s, s), { level: 0 }],
    [`${name}_normal.png`]: [encodeRGB8(maps.normal, s, s), { level: 0 }],
    [`${name}_rough.png`]: [encodeGrey16(maps.roughness, s, s), { level: 0 }],
    [`${name}_metal.png`]: [encodeGrey16(maps.metallic, s, s), { level: 0 }],
    [`${name}_occlusion.png`]: [encodeGrey16(maps.ao, s, s), { level: 0 }],
    [`${name}_displace.png`]: [encodeGrey16(maps.height, s, s), { level: 0 }],
    [`${name}.ptex`]: strToU8(ptexWithValues(input)),
    'load_in_blender.py': strToU8(BLENDER_SCRIPT.replace(/__MATERIAL_NAME__/g, name)),
    'README.txt': strToU8(readme(input)),
  };
  return zipSync(files, { level: 6 });
}

function readme({ name, maps, manifest }: ZipInput): string {
  return `${name} - baked in the browser by Teal Bricks Live
Pattern: ${manifest.variant.label}
Resolution: ${maps.size} x ${maps.size}
Shader: ${manifest.generatedBy}

Files
  ${name}_albedo.png     Base Color (sRGB, 8-bit)
  ${name}_normal.png     Normal Map node, OpenGL / Y+ (Non-Color, 8-bit)
  ${name}_rough.png      Roughness (Non-Color, 16-bit)
  ${name}_metal.png      Metallic (Non-Color, 16-bit)
  ${name}_occlusion.png  Ambient occlusion (Non-Color, 16-bit)
  ${name}_displace.png   Displacement height, 1 = raised (Non-Color, 16-bit)
  ${name}.ptex           The Material Maker graph with these exact settings

Blender
  Option A: select a mesh, open the Scripting workspace, open load_in_blender.py
            from this folder and press Run Script.
  Option B: Node Wrangler - select the Principled BSDF, press Ctrl+Shift+T and
            pick the six PNG files.

The maps use the same formulas as Material Maker's own "Blender" export target.
Material Maker writes roughness/metal/AO/height as EXR; these are 16-bit PNGs.
`;
}
