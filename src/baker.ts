// Runs Material Maker's generated GLSL on the GPU and bakes it into PBR maps.
// Every slider change re-renders these maps (the uniforms change, the shader
// code does not), so the preview updates in real time.
import * as THREE from 'three';
import { uniformArrays } from './material';
import type { Manifest, ShaderBundle, Values } from './types';

export type PassId = 'albedo' | 'albedoRaw' | 'orm' | 'normal' | 'height';
const PASSES: PassId[] = ['albedo', 'orm', 'normal', 'height'];

const VERTEX = /* glsl */ `
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/**
 * Wrap Material Maker's chunk in a fragment shader for one output map.
 * The formulas match Material Maker's own "Blender" export target
 * (material.mmg outputs 0, 7, 8, 9, 12 and 13).
 */
export function fragmentSource(chunk: string, pass: PassId): string {
  const index = { albedo: 0, albedoRaw: 0, orm: 1, normal: 2, height: 3 }[pass];
  return /* glsl */ `precision highp float;
precision highp int;
#define MM_PASS ${index}
${pass === 'albedo' ? '#define MM_LINEAR_ALBEDO 1' : ''}
in vec2 vUv;
layout(location = 0) out vec4 fragColor;
${chunk}
vec3 tbl_srgb_to_linear(vec3 c) {
  return mix(pow((c + vec3(0.055)) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045))));
}
void main() {
  // Material Maker's UV origin is the top-left of the image.
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
#if MM_PASS == 0
  vec3 albedo = clamp(mm_albedo(uv), 0.0, 1.0);
#ifdef MM_LINEAR_ALBEDO
  albedo = tbl_srgb_to_linear(albedo);
#endif
  fragColor = vec4(albedo, 1.0);
#elif MM_PASS == 1
  fragColor = vec4(mm_ao(uv), mm_roughness(uv), mm_metallic(uv), 1.0);
#elif MM_PASS == 2
  fragColor = vec4(mm_normal(uv) * vec3(-1.0, 1.0, -1.0) + vec3(1.0, 0.0, 1.0), 1.0);
#else
  fragColor = vec4(vec3(1.0 - mm_depth(uv)), 1.0);
#endif
}`;
}

function makeUniforms(manifest: Manifest): Record<string, THREE.IUniform> {
  const uniforms: Record<string, THREE.IUniform> = { mm_seed_variation: { value: 0 } };
  for (const u of manifest.uniforms) {
    const d = u.default ?? [];
    let value: unknown;
    if (u.length) value = new Float32Array(d);
    else if (u.type === 'vec4') value = new THREE.Vector4(d[0], d[1], d[2], d[3]);
    else if (u.type === 'vec3') value = new THREE.Vector3(d[0], d[1], d[2]);
    else if (u.type === 'vec2') value = new THREE.Vector2(d[0], d[1]);
    else if (u.type === 'bool') value = d[0] !== 0;
    else value = d[0] ?? 0;
    uniforms[u.name] = { value };
  }
  return uniforms;
}

export type TargetSet = Record<'albedo' | 'orm' | 'normal' | 'height', THREE.WebGLRenderTarget>;
export const draftSize = (size: number) => Math.max(256, size / 2);

export interface BakedMaps {
  size: number;
  /** RGBA8, top row first (sRGB values, as Material Maker writes albedo PNGs). */
  albedo: Uint8Array;
  normal: Uint8Array;
  roughness: Float32Array;
  metallic: Float32Array;
  ao: Float32Array;
  height: Float32Array;
  ms: number;
}

export class MaterialBaker {
  /** Maps the preview currently shows (full or draft resolution). */
  targets: TargetSet;
  readonly full: TargetSet;
  /** Half-resolution maps used while a slider is being dragged. */
  readonly draft: TargetSet;
  onTargets: (t: TargetSet) => void = () => {};
  bundle: ShaderBundle | null = null;
  lastBakeMs = 0;
  lastBakeSize = 0;
  size = 0;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private materials = new Map<PassId, THREE.RawShaderMaterial>();
  private uniforms: Record<string, THREE.IUniform> = {};

  constructor(renderer: THREE.WebGLRenderer, size: number) {
    this.renderer = renderer;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.full = this.makeSet(size);
    this.draft = this.makeSet(draftSize(size));
    this.targets = this.full;
    this.size = size;
  }

  private makeSet(size: number): TargetSet {
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    const make = (type: THREE.TextureDataType) =>
      new THREE.WebGLRenderTarget(size, size, {
        type,
        depthBuffer: false,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.RepeatWrapping,
        anisotropy: aniso,
      });
    return {
      albedo: make(THREE.HalfFloatType),
      orm: make(THREE.HalfFloatType),
      normal: make(THREE.UnsignedByteType),
      height: make(THREE.HalfFloatType),
    };
  }

  /** Compile a Material Maker shader bundle. Resolves with the compile time in ms. */
  async setShader(bundle: ShaderBundle): Promise<number> {
    const started = performance.now();
    const uniforms = makeUniforms(bundle.manifest);
    const materials = new Map<PassId, THREE.RawShaderMaterial>();
    for (const pass of [...PASSES, 'albedoRaw'] as PassId[]) {
      materials.set(
        pass,
        new THREE.RawShaderMaterial({
          name: `mm-${bundle.manifest.variant.id}-${pass}`,
          glslVersion: THREE.GLSL3,
          vertexShader: VERTEX,
          fragmentShader: fragmentSource(bundle.chunk, pass),
          uniforms,
          depthTest: false,
          depthWrite: false,
        }),
      );
    }
    // Compile the four preview programs without blocking the page.
    for (const pass of PASSES) {
      this.quad.material = materials.get(pass)!;
      await this.renderer.compileAsync(this.quad, this.camera, this.scene);
    }
    const errors = this.programErrors(materials);
    if (errors) {
      materials.forEach((m) => m.dispose());
      throw new Error(errors);
    }
    this.materials.forEach((m) => m.dispose());
    this.materials = materials;
    this.uniforms = uniforms;
    this.bundle = bundle;
    return performance.now() - started;
  }

  private programErrors(materials: Map<PassId, THREE.RawShaderMaterial>): string | null {
    const gl = this.renderer.getContext();
    for (const pass of PASSES) {
      const props = this.renderer.properties.get(materials.get(pass)!) as { currentProgram?: { program: WebGLProgram } };
      const program = props.currentProgram?.program;
      if (program && !gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const logs = (gl.getAttachedShaders(program) ?? [])
          .map((s) => gl.getShaderInfoLog(s) ?? '')
          .filter(Boolean)
          .join('\n');
        console.error(`[teal-bricks-live] ${pass} shader log:\n${logs}`);
        return `Shader for ${pass} failed to compile: ${(logs || gl.getProgramInfoLog(program) || '').trim()}`;
      }
    }
    return null;
  }

  setValues(values: Values, seedVariation = 0) {
    if (!this.bundle) return;
    const arrays = uniformArrays(this.bundle.manifest, values);
    for (const [name, arr] of arrays) {
      const u = this.uniforms[name];
      if (!u) continue;
      const v = u.value;
      if (v instanceof Float32Array) v.set(arr);
      else if (v instanceof THREE.Vector4) v.set(arr[0], arr[1], arr[2], arr[3]);
      else if (v instanceof THREE.Vector3) v.set(arr[0], arr[1], arr[2]);
      else if (v instanceof THREE.Vector2) v.set(arr[0], arr[1]);
      else if (typeof v === 'boolean') u.value = arr[0] !== 0;
      else u.value = arr[0];
    }
    this.uniforms.mm_seed_variation.value = seedVariation;
  }

  resize(size: number) {
    if (size === this.size) return;
    for (const t of Object.values(this.full)) t.setSize(size, size);
    for (const t of Object.values(this.draft)) t.setSize(draftSize(size), draftSize(size));
    this.size = size;
  }

  /**
   * Bake the preview maps. `draft` renders at half resolution (used while a
   * slider moves); `measure` waits for the GPU so the reported time is real.
   */
  bake({ draft = false, measure = false } = {}): number {
    if (!this.bundle) return 0;
    const set = draft ? this.draft : this.full;
    const started = performance.now();
    const previous = this.renderer.getRenderTarget();
    for (const pass of PASSES) {
      this.quad.material = this.materials.get(pass)!;
      this.renderer.setRenderTarget(set[pass as keyof TargetSet]);
      this.renderer.render(this.scene, this.camera);
    }
    this.renderer.setRenderTarget(previous);
    if (measure) {
      const px = new Uint8Array(4);
      this.renderer.readRenderTargetPixels(set.normal, 0, 0, 1, 1, px);
      this.lastBakeMs = performance.now() - started;
      this.lastBakeSize = set.normal.width;
    }
    if (set !== this.targets) {
      this.targets = set;
      this.onTargets(set);
    }
    return this.lastBakeMs;
  }

  /**
   * Render full-resolution maps for download. Rendered in tiles so a 4K bake
   * never becomes one long GPU command (which could reset the context).
   */
  async exportMaps(size: number, tile = 512): Promise<BakedMaps> {
    if (!this.bundle) throw new Error('No shader loaded');
    const started = performance.now();
    const target = (type: THREE.TextureDataType) =>
      new THREE.WebGLRenderTarget(size, size, { type, depthBuffer: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const rts = {
      albedoRaw: target(THREE.UnsignedByteType),
      normal: target(THREE.UnsignedByteType),
      orm: target(THREE.FloatType),
      height: target(THREE.FloatType),
    };
    // The raw-albedo program is compiled on first export.
    this.quad.material = this.materials.get('albedoRaw')!;
    await this.renderer.compileAsync(this.quad, this.camera, this.scene);
    const previous = this.renderer.getRenderTarget();
    try {
      for (const [pass, rt] of Object.entries(rts) as [PassId, THREE.WebGLRenderTarget][]) {
        this.quad.material = this.materials.get(pass)!;
        rt.scissorTest = true;
        for (let y = 0; y < size; y += tile) {
          for (let x = 0; x < size; x += tile) {
            rt.scissor.set(x, y, Math.min(tile, size - x), Math.min(tile, size - y));
            this.renderer.setRenderTarget(rt);
            this.renderer.render(this.scene, this.camera);
          }
          // Hand the default framebuffer back before yielding, otherwise the
          // next animation frame would draw the 3D view into this target.
          this.renderer.setRenderTarget(previous);
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      const n = size * size;
      const albedo = await this.readBytes(rts.albedoRaw, size);
      const normal = await this.readBytes(rts.normal, size);
      const orm = await this.readFloats(rts.orm, size);
      const heightRGBA = await this.readFloats(rts.height, size);
      const roughness = new Float32Array(n);
      const metallic = new Float32Array(n);
      const ao = new Float32Array(n);
      const height = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        ao[i] = orm[i * 4];
        roughness[i] = orm[i * 4 + 1];
        metallic[i] = orm[i * 4 + 2];
        height[i] = heightRGBA[i * 4];
      }
      return { size, albedo, normal, roughness, metallic, ao, height, ms: performance.now() - started };
    } finally {
      this.renderer.setRenderTarget(previous);
      Object.values(rts).forEach((rt) => rt.dispose());
    }
  }

  /** Read RGBA8 pixels and flip to top-row-first order. */
  private async readBytes(rt: THREE.WebGLRenderTarget, size: number): Promise<Uint8Array> {
    const out = new Uint8Array(size * size * 4);
    const strip = Math.max(1, Math.min(size, Math.floor((16 << 20) / (size * 4))));
    const buf = new Uint8Array(size * strip * 4);
    for (let y = 0; y < size; y += strip) {
      const h = Math.min(strip, size - y);
      this.renderer.readRenderTargetPixels(rt, 0, y, size, h, buf);
      for (let r = 0; r < h; r++) out.set(buf.subarray(r * size * 4, (r + 1) * size * 4), (size - 1 - (y + r)) * size * 4);
      await new Promise((res) => setTimeout(res, 0));
    }
    return out;
  }

  private async readFloats(rt: THREE.WebGLRenderTarget, size: number): Promise<Float32Array> {
    const out = new Float32Array(size * size * 4);
    const strip = Math.max(1, Math.min(size, Math.floor((16 << 20) / (size * 16))));
    const buf = new Float32Array(size * strip * 4);
    for (let y = 0; y < size; y += strip) {
      const h = Math.min(strip, size - y);
      this.renderer.readRenderTargetPixels(rt, 0, y, size, h, buf);
      for (let r = 0; r < h; r++) out.set(buf.subarray(r * size * 4, (r + 1) * size * 4), (size - 1 - (y + r)) * size * 4);
      await new Promise((res) => setTimeout(res, 0));
    }
    return out;
  }

  dispose() {
    this.materials.forEach((m) => m.dispose());
    [...Object.values(this.full), ...Object.values(this.draft)].forEach((t) => t.dispose());
    this.quad.geometry.dispose();
  }
}
