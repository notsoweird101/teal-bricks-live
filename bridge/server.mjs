#!/usr/bin/env node
// Teal Bricks Live - local Material Maker bridge.
//
//  * Watches material-maker/teal_bricks.ptex. When you save the graph in
//    Material Maker, it re-runs Material Maker's CLI with the "Web/WebGL2 Live"
//    export target and pushes the new shader to every open browser tab (SSE).
//  * POST /bridge/bake  - Material Maker bakes the browser's current settings
//    with its own Blender export target and returns the files as a ZIP.
//  * POST /bridge/save  - writes the browser's settings into the .ptex.
//  * POST /bridge/open  - opens the .ptex in the Material Maker editor.
//  * Serves the built app from dist/ (npm run live).
//
// Listens on 127.0.0.1 only. Options: --port 5310, --ptex <file>, --no-startup-export
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { zipSync } from 'fflate';
import {
  CONTROLS_PATH,
  PTEX_PATH,
  ROOT,
  applySettings,
  buildManifest,
  exportLiveGlsl,
  exportPtex,
  findMaterialMaker,
  loadJson,
  materialMakerVersion,
  parseLiveGlsl,
  setExportSize,
  toWebGLChunk,
} from '../scripts/mm-lib.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const PORT = Number(arg('--port', process.env.TBL_BRIDGE_PORT ?? 5310));
const PTEX = path.resolve(arg('--ptex', process.env.TBL_PTEX ?? PTEX_PATH));
const STARTUP_EXPORT = !args.includes('--no-startup-export');
const DIST = path.join(ROOT, 'dist');
const GENERATED = path.join(ROOT, 'src/generated');
const ALLOWED_ORIGINS = [/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/, /^https:\/\/notsoweird101\.github\.io$/];
const SIZES = [256, 512, 1024, 2048, 4096];

const spec = await loadJson(CONTROLS_PATH);
const version = await materialMakerVersion();
const exe = findMaterialMaker();

const status = { ok: true, materialMaker: exe, materialMakerVersion: version, ptex: PTEX, watching: false, state: 'idle', message: undefined };
let live = null; // { chunk, manifest, seconds, reason, at }
let lastExportedHash = null;
const clients = new Set();

// ---------------------------------------------------------------------------
// One Material Maker job at a time.
// ---------------------------------------------------------------------------
let queue = Promise.resolve();
function job(state, fn) {
  const run = queue.then(async () => {
    setState(state);
    try {
      return await fn();
    } finally {
      setState('idle');
    }
  });
  queue = run.catch(() => {});
  return run;
}

function setState(state, message) {
  status.state = state;
  status.message = message;
  broadcast('status', status);
}

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ---------------------------------------------------------------------------
// Live re-export when the .ptex changes
// ---------------------------------------------------------------------------
const hash = (s) => createHash('sha256').update(s).digest('hex');

async function exportLive(reason) {
  const text = await readFile(PTEX, 'utf8');
  const h = hash(text);
  if (h === lastExportedHash && reason !== 'startup') return;
  lastExportedHash = h;
  await job('exporting', async () => {
    const ptex = JSON.parse(text);
    const { glsl, seconds } = await exportLiveGlsl(ptex);
    const parsed = parseLiveGlsl(glsl);
    const graphNode = ptex.nodes.find((n) => n.name === spec.variants.node);
    const index = Number(graphNode?.parameters?.[spec.variants.param] ?? 0);
    const base = spec.variants.options.find((o) => o.index === index);
    const variant = { index, id: 'live', label: `Live graph${base ? ` (${base.label})` : ''}` };
    const manifest = buildManifest({ parsed, ptex, spec, variant, materialMakerVersion: version });
    live = { chunk: toWebGLChunk(parsed), manifest, seconds, reason, at: new Date().toISOString() };
    console.log(`[bridge] ${reason}: Material Maker re-exported the graph in ${seconds.toFixed(1)} s (${parsed.uniforms.length} uniforms)`);
    broadcast('shader', live);
  }).catch((e) => {
    console.error(`[bridge] export failed: ${e.message}`);
    setState('error', `Material Maker export failed: ${e.message.split('\n')[0]}`);
    setTimeout(() => status.state === 'error' && setState('idle'), 8000);
  });
}

let debounce = null;
function startWatching() {
  watch(path.dirname(PTEX), (event, file) => {
    if (file !== path.basename(PTEX)) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => existsSync(PTEX) && exportLive('ptex saved'), 600);
  });
  status.watching = true;
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------
async function manifestFor(variant) {
  if (variant === 'live') {
    if (!live) throw new Error('No live graph has been exported yet');
    return { manifest: live.manifest, applyPattern: false };
  }
  const opt = spec.variants.options.find((o) => o.id === variant);
  if (!opt) throw new Error(`Unknown pattern "${variant}"`);
  return { manifest: await loadJson(path.join(GENERATED, `${variant}.json`)), applyPattern: true };
}

function checkValues(values) {
  if (!values || typeof values !== 'object') throw new Error('values must be an object');
  for (const [k, v] of Object.entries(values)) {
    const ok =
      (typeof v === 'number' && Number.isFinite(v)) ||
      (Array.isArray(v) && v.every((c) => Array.isArray(c) && c.length === 3 && c.every((x) => typeof x === 'number' && Number.isFinite(x))));
    if (!ok) throw new Error(`invalid value for ${k}`);
  }
  return values;
}

async function graphWith(variant, values) {
  const { manifest, applyPattern } = await manifestFor(variant);
  const ptex = JSON.parse(await readFile(PTEX, 'utf8'));
  return applySettings(ptex, spec, manifest, checkValues(values), { applyPattern });
}

async function bake(body) {
  const size = Number(body.size);
  if (!SIZES.includes(size)) throw new Error(`size must be one of ${SIZES.join(', ')}`);
  const ptex = setExportSize(await graphWith(String(body.variant), body.values), size);
  return job('baking', async () => {
    const res = await exportPtex(ptex, 'Blender', { timeoutMs: 600_000, size });
    try {
      const files = {};
      for (const f of await readdir(res.outDir)) files[f] = [await readFile(path.join(res.outDir, f)), { level: f.endsWith('.png') ? 0 : 6 }];
      files['teal_bricks.ptex'] = new TextEncoder().encode(JSON.stringify(ptex, null, '\t'));
      files['README.txt'] = new TextEncoder().encode(
        `Baked by Material Maker ${version} (Blender export target) from the settings in Teal Bricks Live.\n` +
          `Export took ${res.seconds.toFixed(1)} s at ${size} x ${size}.\n`,
      );
      console.log(`[bridge] Material Maker baked ${Object.keys(files).length - 2} maps at ${size}px in ${res.seconds.toFixed(1)} s`);
      return { zip: zipSync(files), seconds: res.seconds };
    } finally {
      await rm(res.work, { recursive: true, force: true });
    }
  });
}

async function save(body) {
  const ptex = await graphWith(String(body.variant), body.values);
  await writeFile(PTEX, JSON.stringify(ptex, null, '\t') + '\n');
  return { path: PTEX };
}

function openInMaterialMaker() {
  if (!exe) throw new Error('Material Maker was not found');
  const child =
    process.platform === 'darwin'
      ? spawn('open', ['-a', path.resolve(exe, '../../..'), PTEX], { detached: true, stdio: 'ignore' })
      : spawn(exe, [PTEX], { detached: true, stdio: 'ignore' });
  child.unref();
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.some((r) => r.test(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.setHeader('Access-Control-Expose-Headers', 'x-mm-seconds');
    return true;
  }
  return !origin; // same-origin / non-browser requests carry no Origin header
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1 << 20) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('invalid JSON'));
      }
    });
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

async function serveStatic(req, res) {
  if (!existsSync(DIST)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('dist/ not built. Run `npm run live` (or `npm run build`).');
    return;
  }
  const url = new URL(req.url, 'http://x');
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.join(DIST, path.normalize(rel));
  if (!file.startsWith(DIST) || !existsSync(file)) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(await readFile(file));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/bridge/')) return serveStatic(req, res);
  if (!cors(req, res)) return res.writeHead(403).end('origin not allowed');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const json = (code, data) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  try {
    if (req.method === 'GET' && url.pathname === '/bridge/status') return json(200, status);
    if (req.method === 'GET' && url.pathname === '/bridge/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`event: status\ndata: ${JSON.stringify(status)}\n\n`);
      if (live) res.write(`event: shader\ndata: ${JSON.stringify({ ...live, reason: 'startup' })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/bridge/bake') {
      const { zip, seconds } = await bake(await readBody(req));
      res.writeHead(200, { 'content-type': 'application/zip', 'x-mm-seconds': seconds.toFixed(2) });
      return res.end(Buffer.from(zip));
    }
    if (req.method === 'POST' && url.pathname === '/bridge/save') return json(200, await save(await readBody(req)));
    if (req.method === 'POST' && url.pathname === '/bridge/open') {
      openInMaterialMaker();
      return json(200, { ok: true });
    }
    json(404, { error: 'not found' });
  } catch (e) {
    console.error(`[bridge] ${req.method} ${url.pathname}: ${e.message}`);
    res.writeHead(400, { 'content-type': 'text/plain' }).end(e.message);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Teal Bricks Live bridge on http://127.0.0.1:${PORT}/`);
  console.log(`  Material Maker: ${exe ? `${version} (${exe})` : 'NOT FOUND - set MATERIAL_MAKER'}`);
  console.log(`  Watching:       ${PTEX}`);
  if (!existsSync(DIST)) console.log('  (dist/ missing: run `npm run build` to serve the app here, or use `npm run dev`)');
  if (exe) {
    startWatching();
    if (STARTUP_EXPORT) exportLive('startup');
  }
});
