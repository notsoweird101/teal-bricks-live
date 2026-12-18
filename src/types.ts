export type ControlKind = 'float' | 'gradientColours' | 'gradientGrey' | 'colourGrey' | 'seed';

export type RGB = [number, number, number];

export interface ControlSpec {
  id: string;
  group: string;
  label: string;
  kind: ControlKind;
  /** Material Maker node path, as printed in the generated shader comments. */
  node: string;
  param?: string | string[];
  /** Where the value is stored in the .ptex when it differs from node/param. */
  ptex?: { node: string; param: string | string[] };
  index?: number;
  min?: number;
  max?: number;
  step?: number;
  optional?: boolean;
}

export interface Control extends ControlSpec {
  /** Uniforms Material Maker generated for this control. */
  uniforms: string[];
  default: number | RGB[];
  positions?: number[];
  seedOffset?: number;
}

export interface UniformInfo {
  name: string;
  type: 'float' | 'int' | 'bool' | 'vec2' | 'vec3' | 'vec4' | 'sampler2D';
  length: number | null;
  default: number[] | null;
}

export interface VariantInfo {
  index: number;
  id: string;
  label: string;
}

export interface Manifest {
  material: string;
  variant: VariantInfo;
  generatedBy: string;
  connected: Record<string, boolean>;
  materialParams: Record<string, number[]>;
  uniforms: UniformInfo[];
  controls: Control[];
  unavailableControls: string[];
}

export interface Palette {
  id: string;
  label: string;
  brickColours: string[];
  mortarColours: string[];
}

export interface GeneratedIndex {
  material: string;
  materialMakerVersion: string;
  target: string;
  defaultVariant: string;
  variants: VariantInfo[];
  groups: { id: string; label: string }[];
  palettes: Palette[];
}

export interface ControlsSpec {
  material: string;
  variants: {
    node: string;
    param: string;
    configNode: string;
    default: number;
    options: VariantInfo[];
  };
  groups: { id: string; label: string }[];
  controls: ControlSpec[];
  palettes: Palette[];
}

export type Value = number | RGB[];
export type Values = Record<string, Value>;

/** A compiled-ready material: Material Maker's GLSL chunk plus its manifest. */
export interface ShaderBundle {
  chunk: string;
  manifest: Manifest;
  /** "build" = exported by `npm run mm:export`; "live" = re-exported by the bridge. */
  source: 'build' | 'live';
}
