// Shared helpers for driving the Material Maker command line and turning the
// output of the "Web/WebGL2 Live" export target into something WebGL2 can run.
// Used by scripts/export-shaders.mjs (build time) and bridge/server.mjs (live).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findNode } from '../shared/ptex.mjs';

export { applySettings, applyValues, applyVariant, findNode, setExportSize, syncConfiguration } from '../shared/ptex.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MM_DIR = path.join(ROOT, 'material-maker');
export const PTEX_PATH = path.join(MM_DIR, 'teal_bricks.ptex');
export const CONTROLS_PATH = path.join(MM_DIR, 'controls.json');
export const TARGET_NAME = 'Web/WebGL2 Live';
export const TARGET_FILE = 'material_export_web_webgl2_live.mme';
export const TARGET_SOURCE = path.join(MM_DIR, 'export-target', TARGET_FILE);

/** Locate the Material Maker executable (MATERIAL_MAKER overrides). */
export function findMaterialMaker() {
  const candidates = [
    process.env.MATERIAL_MAKER,
    '/Applications/Material Maker.app/Contents/MacOS/Material Maker',
    path.join(os.homedir(), 'Applications/Material Maker.app/Contents/MacOS/Material Maker'),
    '/usr/bin/material_maker',
    '/usr/local/bin/material_maker',
    'C:\\Program Files\\Material Maker\\material_maker.exe',
  ].filter(Boolean);
  return candidates.find((c) => existsSync(c)) ?? null;
}

/** Material Maker's user:// folder (Godot app user dir "material_maker_2"). */
export function materialMakerUserDir() {
  if (process.env.MATERIAL_MAKER_USER_DIR) return process.env.MATERIAL_MAKER_USER_DIR;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library/Application Support/material_maker_2');
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(home, 'AppData/Roaming'), 'material_maker_2');
  return path.join(process.env.XDG_DATA_HOME ?? path.join(home, '.local/share'), 'material_maker_2');
}

/**
 * Material Maker loads extra export targets from user://export_targets/*.mme at
 * start-up. Copy ours there (only when it changed) so the CLI can use it.
 */
export async function installExportTarget() {
  const dir = path.join(materialMakerUserDir(), 'export_targets');
  const dest = path.join(dir, TARGET_FILE);
  const source = await readFile(TARGET_SOURCE, 'utf8');
  const current = existsSync(dest) ? await readFile(dest, 'utf8') : null;
  if (current !== source) {
    await mkdir(dir, { recursive: true });
    await copyFile(TARGET_SOURCE, dest);
    return { dest, installed: true };
  }
  return { dest, installed: false };
}

/** Run the Material Maker CLI and resolve with its exit code and log. */
export function runMaterialMaker(args, { timeoutMs = 240_000 } = {}) {
  const exe = findMaterialMaker();
  if (!exe) return Promise.reject(new Error('Material Maker was not found. Install it or set MATERIAL_MAKER to its executable.'));
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Material Maker timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, log });
    });
  });
}

/**
 * Export a ptex (object or JSON text) with the given target into a fresh temp
 * folder. Returns the folder and log; the caller removes the folder.
 */
export async function exportPtex(ptex, target, { name = 'teal_bricks', timeoutMs, size } = {}) {
  const work = await mkdtemp(path.join(os.tmpdir(), 'tbl-mm-'));
  const ptexFile = path.join(work, `${name}.ptex`);
  const outDir = path.join(work, 'out');
  await mkdir(outDir, { recursive: true });
  await writeFile(ptexFile, typeof ptex === 'string' ? ptex : JSON.stringify(ptex, null, '\t'));
  const started = Date.now();
  // Material Maker 1.8 reads the resolution from --size (the Material node's
  // size parameter is set too, for versions that use it).
  const sizeArgs = size ? ['--size', String(size)] : [];
  const { code, log } = await runMaterialMaker(['--export-material', '--target', target, ...sizeArgs, '-o', outDir, ptexFile], { timeoutMs });
  const ok = /Files succesfully exported|Files successfully exported/.test(log);
  if (!ok) {
    await rm(work, { recursive: true, force: true });
    throw new Error(`Material Maker export failed (exit ${code}).\n${log.slice(-2000)}`);
  }
  return { work, outDir, prefix: path.join(outDir, name), log, seconds: (Date.now() - started) / 1000 };
}

/** Export with the live WebGL target and return the raw generated GLSL. */
export async function exportLiveGlsl(ptex, opts = {}) {
  await installExportTarget();
  const res = await exportPtex(ptex, TARGET_NAME, opts);
  try {
    const glsl = await readFile(`${res.prefix}.mm.glsl`, 'utf8');
    return { glsl, seconds: res.seconds, log: res.log };
  } finally {
    await rm(res.work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Parsing the generated GLSL
// ---------------------------------------------------------------------------

const UNIFORM_RE = /^uniform\s+(float|int|bool|vec2|vec3|vec4|sampler2D)\s+(\w+)(?:\[(\d+)\])?\s*(?:=\s*(.*))?;\s*$/;
const NODE_RE = /\/\/ #(?:code|output\d+|globals|instance): (.+?) \(o(\d+)\)/g;
const NUMBER_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function parseDefault(type, init) {
  if (init == null) return null;
  if (type === 'bool') return [init.trim() === 'true' ? 1 : 0];
  // Strip constructor names (vec4(, float[]( ...) and keep the numbers.
  const body = init.replace(/\b(?:vec[234]|float|int|bool)\s*(?:\[\s*\d*\s*\])?\s*\(/g, '(');
  return (body.match(NUMBER_RE) ?? []).map(Number);
}

/** Parse the export into header info, uniforms, node ids and code sections. */
export function parseLiveGlsl(text) {
  const lines = text.split('\n');
  const header = { material: null, params: {}, connected: {} };
  for (const l of lines) {
    let m;
    if ((m = l.match(/^\/\/ MM_MATERIAL (\S+)/))) header.material = m[1];
    else if ((m = l.match(/^\/\/ MM_PARAM (\w+) (.*)$/))) header.params[m[1]] = m[2].trim().split(/\s+/).map(Number);
    else if ((m = l.match(/^\/\/ MM_CONNECTED (\w+) (true|false)/))) header.connected[m[1]] = m[2] === 'true';
  }
  const begin = lines.findIndex((l) => l.startsWith('// MM_BEGIN_DEFINITIONS'));
  const end = lines.findIndex((l) => l.startsWith('// MM_END_DEFINITIONS'));
  const stop = lines.findIndex((l) => l.trim() === '// MM_END');
  if (begin < 0 || end < 0 || stop < 0) throw new Error('Not a "Web/WebGL2 Live" export (section markers missing).');

  const uniforms = [];
  const definitions = [];
  for (const l of lines.slice(begin + 1, end)) {
    const m = l.match(UNIFORM_RE);
    if (m) {
      const [, type, name, len, init] = m;
      uniforms.push({ name, type, length: len ? Number(len) : null, default: parseDefault(type, init) });
      definitions.push(`uniform ${type} ${name}${len ? `[${len}]` : ''};`);
    } else {
      definitions.push(l);
    }
  }
  const functions = lines.slice(end + 1, stop);

  const nodes = {};
  for (const m of text.matchAll(NODE_RE)) nodes[m[1]] = `o${m[2]}`;
  // The material node has no code comment; identify it by its own parameters.
  const mat = uniforms.find((u) => /^p_(o\d+)_depth_scale$/.test(u.name));
  if (mat) nodes.__material__ = mat.name.match(/^p_(o\d+)_/)[1];

  const samplers = uniforms.filter((u) => u.type === 'sampler2D').map((u) => u.name);
  return { header, uniforms, nodes, samplers, definitions: definitions.join('\n'), functions: functions.join('\n') };
}

/** GLSL ES 3.00 chunk (no #version/main): uniforms without initialisers + MM code. */
export function toWebGLChunk(parsed) {
  if (parsed.samplers.length) {
    throw new Error(
      `The graph uses buffered nodes (${parsed.samplers.join(', ')}). Turn their "Buffer" option off so Material Maker emits pure shader code.`,
    );
  }
  return [
    '// ---- generated by Material Maker ("Web/WebGL2 Live" export target) ----',
    'uniform float mm_seed_variation;',
    parsed.definitions,
    parsed.functions,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

const asArray = (p) => (Array.isArray(p) ? p : [p]);
const round = (x) => Math.round(x * 1e6) / 1e6;

/** Build the app manifest for one exported variant. */
export function buildManifest({ parsed, ptex, spec, variant, materialMakerVersion }) {
  const byName = new Map(parsed.uniforms.map((u) => [u.name, u]));
  const controls = [];
  const missing = [];
  for (const c of spec.controls) {
    const id = parsed.nodes[c.node];
    const out = { ...c };
    const need = (name) => {
      const u = byName.get(name);
      if (!u) throw new Error(`uniform ${name} missing`);
      return u;
    };
    try {
      if (!id) throw new Error(`node ${c.node} not in generated shader`);
      switch (c.kind) {
        case 'float': {
          const us = asArray(c.param).map((p) => need(`p_${id}_${p}`));
          out.uniforms = us.map((u) => u.name);
          out.default = round(us[0].default[0]);
          break;
        }
        case 'gradientColours': {
          const u = need(`p_${id}_${c.param}_col`);
          out.uniforms = [u.name];
          const pts = [];
          for (let i = 0; i < u.length; i++) pts.push(u.default.slice(i * 4, i * 4 + 3).map(round));
          out.default = pts;
          out.positions = need(`p_${id}_${c.param}_pos`).default.map(round);
          break;
        }
        case 'gradientGrey': {
          const u = need(`p_${id}_${c.param}_col`);
          out.uniforms = [u.name];
          out.default = round(u.default[c.index * 4]);
          break;
        }
        case 'colourGrey': {
          const u = need(`p_${id}_${c.param}`);
          out.uniforms = [u.name];
          out.default = round(u.default[0]);
          break;
        }
        case 'seed': {
          const u = need(`seed_${id}`);
          out.uniforms = [u.name];
          out.default = u.default[0];
          const node = findNode(ptex, c.node);
          if (!node || typeof node.seed !== 'number') throw new Error(`no seed on ptex node ${c.node}`);
          out.seedOffset = u.default[0] - node.seed;
          break;
        }
        default:
          throw new Error(`unknown control kind ${c.kind}`);
      }
      controls.push(out);
    } catch (e) {
      if (!c.optional) throw new Error(`control "${c.id}": ${e.message}`);
      missing.push(c.id);
    }
  }
  return {
    material: parsed.header.material,
    variant,
    generatedBy: `Material Maker ${materialMakerVersion ?? ''} via the "${TARGET_NAME}" export target`.replace('  ', ' '),
    connected: parsed.header.connected,
    materialParams: parsed.header.params,
    uniforms: parsed.uniforms.map(({ name, type, length, default: d }) => ({ name, type, length, default: d })),
    controls,
    unavailableControls: missing,
  };
}

export async function loadJson(p) {
  return JSON.parse(await readFile(p, 'utf8'));
}

export async function materialMakerVersion() {
  const exe = findMaterialMaker();
  if (!exe) return null;
  const plist = path.resolve(path.dirname(exe), '../Info.plist');
  if (existsSync(plist)) {
    const m = (await readFile(plist, 'utf8')).match(/CFBundleShortVersionString<\/key>\s*<string>([^<]+)</);
    if (m) return m[1];
  }
  return 'unknown';
}
