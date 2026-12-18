import type { Manifest, Values, ControlsSpec } from '../src/types';

export type Ptex = { nodes?: PtexNode[]; [k: string]: unknown };
export type PtexNode = { name: string; type: string; seed?: number; parameters?: Record<string, any>; nodes?: PtexNode[]; [k: string]: any };

export function findNode(ptex: Ptex, nodePath: string): PtexNode | null;
export function setNodeParam(ptex: Ptex, nodePath: string, param: string, value: unknown): void;
export function applyVariant(ptex: Ptex, spec: Pick<ControlsSpec, 'variants'>, index: number): Ptex;
export function applyValues(ptex: Ptex, manifest: Pick<Manifest, 'controls'>, values: Values): Ptex;
export function syncConfiguration(ptex: Ptex, spec: Pick<ControlsSpec, 'variants'>): Ptex;
export function applySettings(
  ptex: Ptex,
  spec: Pick<ControlsSpec, 'variants'>,
  manifest: Pick<Manifest, 'controls' | 'variant'>,
  values: Values,
  opts?: { applyPattern?: boolean },
): Ptex;
export function setExportSize(ptex: Ptex, pixels: number): Ptex;
