import './style.css';
import { MaterialBaker } from './baker';
import { BridgeClient, type BridgeStatus, type LiveShaderEvent } from './bridge';
import { buildBlenderZip } from './exporter';
import {
  applyPalette,
  carryOverValues,
  decodeShare,
  defaultValues,
  encodeShare,
  randomSeed,
  rgbToHex,
  hexToRgb,
  sanitizeValues,
} from './material';
import { Preview, THUMBS, type MapView, type MeshId } from './preview';
import type { Control, ControlsSpec, GeneratedIndex, Manifest, RGB, ShaderBundle, Values } from './types';
import INDEX from './generated/index.json';
import CONTROLS from '../material-maker/controls.json';
import PTEX_TEXT from '../material-maker/teal_bricks.ptex?raw';

const index = INDEX as GeneratedIndex;
const spec = CONTROLS as unknown as ControlsSpec;
const glslFiles = import.meta.glob('./generated/*.glsl', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;
const manifestFiles = import.meta.glob('./generated/*.json', { import: 'default' }) as Record<string, () => Promise<Manifest>>;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  variant: index.defaultVariant,
  values: {} as Values,
  bundle: null as ShaderBundle | null,
  live: null as ShaderBundle | null,
  dirty: true,
  loadToken: 0,
};

const canvas = $<HTMLCanvasElement>('view');
const preview = new Preview(canvas);
const baker = new MaterialBaker(preview.renderer, Number(($<HTMLSelectElement>('quality')).value));
preview.attach(baker);
const bridge = new BridgeClient();

let readyResolve!: () => void;
const ready = new Promise<void>((r) => (readyResolve = r));

// ---------------------------------------------------------------------------
// Loading Material Maker shader bundles
// ---------------------------------------------------------------------------
async function loadBuildBundle(id: string): Promise<ShaderBundle> {
  const glsl = glslFiles[`./generated/${id}.glsl`];
  const json = manifestFiles[`./generated/${id}.json`];
  if (!glsl || !json) throw new Error(`Unknown pattern ${id}`);
  const [chunk, manifest] = await Promise.all([glsl(), json()]);
  return { chunk, manifest, source: 'build' };
}

async function useBundle(bundle: ShaderBundle, values: Values) {
  const token = ++state.loadToken;
  setShaderStatus('busy', `Compiling Material Maker shader (${bundle.manifest.variant.label})…`);
  try {
    const ms = await baker.setShader(bundle);
    if (token !== state.loadToken) return;
    state.bundle = bundle;
    state.variant = bundle.manifest.variant.id;
    state.values = sanitizeValues(bundle.manifest, values);
    renderControls();
    syncPatternSelect();
    const m = bundle.manifest;
    setShaderStatus(
      'ok',
      `${bundle.source === 'live' ? 'Live graph from Material Maker' : m.variant.label} · ${m.uniforms.length} live uniforms · compiled in ${Math.round(ms)} ms`,
    );
    $('shader-source').textContent = m.generatedBy;
    markDirty(false);
  } catch (e) {
    console.error(e);
    setShaderStatus('error', `Shader failed: ${(e as Error).message.slice(0, 160)}`);
  }
}

async function selectVariant(id: string) {
  if (id === 'live' && state.live) {
    await useBundle(state.live, carryOverValues(state.live.manifest, state.values));
    return;
  }
  const bundle = await loadBuildBundle(id);
  await useBundle(bundle, carryOverValues(bundle.manifest, state.values, ['layout']));
}

// ---------------------------------------------------------------------------
// UI: pattern, palettes, controls
// ---------------------------------------------------------------------------
function syncPatternSelect() {
  const sel = $<HTMLSelectElement>('pattern');
  const opts = index.variants.map((v) => `<option value="${v.id}">${v.label}</option>`);
  if (state.live) opts.push(`<option value="live">Live graph (from Material Maker)</option>`);
  sel.innerHTML = opts.join('');
  sel.value = state.variant;
}

function renderPalettes() {
  const box = $('palettes');
  box.innerHTML = '';
  for (const p of index.palettes) {
    const b = document.createElement('button');
    b.className = 'palette';
    b.title = p.label;
    b.dataset.palette = p.id;
    b.innerHTML = `<span class="swatches">${p.brickColours
      .slice(0, 4)
      .map((c) => `<i style="background:${c}"></i>`)
      .join('')}</span><span>${p.label.replace(/ \(.*\)/, '')}</span>`;
    b.onclick = () => {
      if (!state.bundle) return;
      state.values = applyPalette(state.bundle.manifest, state.values, p);
      renderControls();
      markDirty();
    };
    box.appendChild(b);
  }
}

function fmt(c: Control, v: number) {
  if (c.kind === 'seed') return String(Math.round(v));
  const step = c.step ?? 0.01;
  return step >= 1 ? String(Math.round(v)) : v.toFixed(step < 0.01 ? 3 : 2);
}

function renderControls() {
  const root = $('controls');
  const open = new Set([...root.querySelectorAll('details[open]')].map((d) => (d as HTMLElement).dataset.group));
  root.innerHTML = '';
  if (!state.bundle) return;
  const controls = state.bundle.manifest.controls;
  for (const g of index.groups) {
    const items = controls.filter((c) => c.group === g.id);
    if (!items.length) continue;
    const det = document.createElement('details');
    det.dataset.group = g.id;
    det.open = open.size ? open.has(g.id) : g.id !== 'seeds';
    det.innerHTML = `<summary>${g.label}<span class="count">${items.length}</span></summary>`;
    const body = document.createElement('div');
    body.className = 'group-body';
    for (const c of items) body.appendChild(controlRow(c));
    det.appendChild(body);
    root.appendChild(det);
  }
}

function controlRow(c: Control): HTMLElement {
  const row = document.createElement('div');
  row.className = `control kind-${c.kind}`;
  row.dataset.control = c.id;
  const mmName = `${c.node}${c.param ? '.' + (Array.isArray(c.param) ? c.param.join('+') : c.param) : ''}`;
  if (c.kind === 'gradientColours') {
    const cols = state.values[c.id] as RGB[];
    row.innerHTML = `<div class="label"><span title="Material Maker: ${mmName}">${c.label}</span></div><div class="colours"></div>`;
    const box = row.querySelector('.colours')!;
    cols.forEach((rgb, i) => {
      const inp = document.createElement('input');
      inp.type = 'color';
      inp.value = rgbToHex(rgb);
      inp.title = `Stop ${i + 1} at ${Math.round((c.positions?.[i] ?? 0) * 100)}%`;
      inp.oninput = () => {
        const next = (state.values[c.id] as RGB[]).map((x) => x.slice() as RGB);
        next[i] = hexToRgb(inp.value);
        state.values[c.id] = next;
        markDirty();
      };
      box.appendChild(inp);
    });
    return row;
  }
  if (c.kind === 'seed') {
    row.innerHTML = `<div class="label"><span title="Material Maker: ${mmName} seed">${c.label}</span><output>${fmt(c, state.values[c.id] as number)}</output></div>
      <button class="ghost" type="button">Shuffle</button>`;
    row.querySelector('button')!.onclick = () => {
      state.values[c.id] = randomSeed();
      row.querySelector('output')!.textContent = fmt(c, state.values[c.id] as number);
      markDirty();
    };
    return row;
  }
  const v = state.values[c.id] as number;
  row.innerHTML = `<div class="label"><span title="Material Maker: ${mmName}">${c.label}</span><output>${fmt(c, v)}</output></div>
    <input type="range" min="${c.min ?? 0}" max="${c.max ?? 1}" step="${c.step ?? 0.01}" value="${v}" aria-label="${c.label}">`;
  const input = row.querySelector('input')!;
  const out = row.querySelector('output')!;
  input.oninput = () => {
    state.values[c.id] = Number(input.value);
    out.textContent = fmt(c, Number(input.value));
    markDirty();
  };
  return row;
}

let lastEdit = 0;
let needsFullBake = false;
function markDirty(interactive = true) {
  state.dirty = true;
  if (interactive) lastEdit = performance.now();
}

// ---------------------------------------------------------------------------
// Status / toast helpers
// ---------------------------------------------------------------------------
function setShaderStatus(kind: 'ok' | 'busy' | 'error', text: string) {
  $('shader-dot').className = `dot ${kind}`;
  $('shader-status').textContent = text;
}

function setBridgeStatus(s: BridgeStatus | null, notTried = false) {
  const connected = !!s;
  const dot = $('bridge-dot');
  const text = $('bridge-status');
  for (const id of ['mm-bake', 'mm-save', 'mm-open']) ($<HTMLButtonElement>(id)).disabled = !connected || s?.state === 'baking';
  $('bridge-retry').hidden = connected;
  if (!s) {
    dot.className = 'dot off';
    $('bridge-retry').textContent = notTried ? 'Connect' : 'Retry';
    text.innerHTML = notTried
      ? 'Running in the browser only. With Material Maker installed, run <code>npm run bridge</code> and press Connect for hot-reload and exact Material Maker bakes.'
      : 'Material Maker bridge offline. Run <code>npm run live</code> on a computer with Material Maker for hot-reload and exact bakes.';
    return;
  }
  dot.className = `dot ${s.state === 'error' ? 'error' : s.state === 'idle' ? 'ok' : 'busy'}`;
  const what =
    s.state === 'exporting' ? 'Material Maker is re-exporting the graph…' : s.state === 'baking' ? 'Material Maker is baking…' : s.message ?? `watching ${s.ptex.split(/[\\/]/).pop()}`;
  text.textContent = `Material Maker ${s.materialMakerVersion ?? ''} connected · ${what}`;
}

let toastTimer = 0;
function toast(text: string, ms = 4200) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), ms);
}

function download(data: Blob, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------
async function browserZip(size: number): Promise<Uint8Array> {
  if (!state.bundle) throw new Error('No shader');
  // Use the latest values even if the next animation frame has not run yet.
  baker.setValues(state.values);
  const maps = await baker.exportMaps(size);
  return buildBlenderZip({
    name: index.material,
    maps,
    manifest: state.bundle.manifest,
    values: state.values,
    ptexText: PTEX_TEXT,
    spec,
    applyPattern: state.bundle.source === 'build',
  });
}

async function onDownload() {
  const size = Number($<HTMLSelectElement>('export-size').value);
  const btn = $<HTMLButtonElement>('download');
  btn.disabled = true;
  $('export-status').textContent = `Baking ${size}×${size} maps on the GPU…`;
  try {
    const t0 = performance.now();
    const zip = await browserZip(size);
    download(new Blob([zip as BlobPart], { type: 'application/zip' }), `${index.material}_${state.variant}_${size}.zip`);
    $('export-status').textContent = `Browser bake: 6 maps + .ptex, ${size}px, ${((performance.now() - t0) / 1000).toFixed(1)} s, ${(zip.length / 1048576).toFixed(1)} MB.`;
  } catch (e) {
    $('export-status').textContent = `Export failed: ${(e as Error).message}`;
  } finally {
    btn.disabled = false;
  }
}

async function onMaterialMakerBake() {
  const size = Number($<HTMLSelectElement>('export-size').value);
  $('export-status').textContent = `Material Maker is baking ${size}px maps with its Blender export target…`;
  try {
    const { blob, seconds } = await bridge.bake({ variant: state.variant, values: state.values, size });
    download(blob, `${index.material}_${state.variant}_${size}_material-maker.zip`);
    $('export-status').textContent = `Material Maker bake finished in ${seconds.toFixed(1)} s (${(blob.size / 1048576).toFixed(1)} MB, PNG + EXR).`;
  } catch (e) {
    $('export-status').textContent = `Material Maker bake failed: ${(e as Error).message.slice(0, 200)}`;
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
$<HTMLSelectElement>('pattern').onchange = (e) => selectVariant((e.target as HTMLSelectElement).value);
$('reset').onclick = () => {
  if (!state.bundle) return;
  state.values = defaultValues(state.bundle.manifest);
  renderControls();
  markDirty();
};
$('randomize').onclick = () => {
  if (!state.bundle) return;
  for (const c of state.bundle.manifest.controls) if (c.kind === 'seed') state.values[c.id] = randomSeed();
  renderControls();
  markDirty();
};
$('share').onclick = async () => {
  const url = `${location.href.split('#')[0]}#s=${encodeShare(state.variant === 'live' ? index.defaultVariant : state.variant, state.values)}`;
  history.replaceState(null, '', url);
  try {
    await navigator.clipboard.writeText(url);
    toast('Link with these settings copied');
  } catch {
    toast('Link is in the address bar');
  }
};
$('download').onclick = onDownload;
$('mm-bake').onclick = onMaterialMakerBake;
$('mm-save').onclick = async () => {
  try {
    const r = await bridge.save({ variant: state.variant, values: state.values });
    toast(`Saved into ${r.path.split('/').slice(-2).join('/')} - Material Maker will re-export it`);
  } catch (e) {
    toast(`Save failed: ${(e as Error).message}`);
  }
};
$('mm-open').onclick = async () => {
  try {
    await bridge.open();
    toast('Opening teal_bricks.ptex in Material Maker');
  } catch (e) {
    toast(`Could not open Material Maker: ${(e as Error).message}`);
  }
};
$('bridge-retry').onclick = () => bridge.connect();

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mesh]')) {
  b.onclick = () => {
    preview.setMesh(b.dataset.mesh as MeshId);
    document.querySelectorAll('[data-mesh]').forEach((x) => x.classList.toggle('active', x === b));
  };
}
$<HTMLInputElement>('tiling').oninput = (e) => {
  preview.tiling = Number((e.target as HTMLInputElement).value);
  preview.applyMeshSettings();
};
$<HTMLInputElement>('displacement').oninput = (e) => {
  preview.displacement = Number((e.target as HTMLInputElement).value);
  preview.applyMeshSettings();
};
$<HTMLInputElement>('sweep').onchange = (e) => (preview.lightSweep = (e.target as HTMLInputElement).checked);
$<HTMLSelectElement>('quality').onchange = (e) => {
  baker.resize(Number((e.target as HTMLSelectElement).value));
  markDirty(false);
};
canvas.addEventListener('click', (e) => {
  const r = canvas.getBoundingClientRect();
  const hit = preview.thumbAt(e.clientX - r.left, e.clientY - r.top);
  if (!hit) return;
  setView(preview.view === hit ? '3d' : hit);
});
function setView(v: MapView) {
  preview.view = v;
  $('view-label').textContent = v === '3d' ? '' : `${v} map · click its thumbnail again for 3D`;
}

bridge.onStatus = (s) => setBridgeStatus(s);
bridge.onShader = async (e: LiveShaderEvent) => {
  state.live = { chunk: e.chunk, manifest: e.manifest, source: 'live' };
  if (e.reason === 'startup' && state.variant !== 'live') {
    // Offer the graph as it is on disk, but don't take over the current view.
    syncPatternSelect();
    return;
  }
  // The graph changed in Material Maker: it is the source of truth, so adopt
  // its values and hot-swap the shader.
  await useBundle(state.live, defaultValues(e.manifest));
  const file = bridge.status?.ptex.split(/[\\/]/).pop() ?? 'the graph';
  toast(`Material Maker re-exported ${file} in ${e.seconds.toFixed(1)} s - shader hot-swapped`);
};

const resize = () => preview.resize();
new ResizeObserver(resize).observe(canvas);
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  setShaderStatus('error', 'The GPU context was lost. Reload the page.');
});

// ---------------------------------------------------------------------------
// Real-time loop: re-bake only when a value changed, render every frame.
// ---------------------------------------------------------------------------
function frame() {
  const now = performance.now();
  // While a control is moving, bake at half resolution; settle at full size.
  const moving = now - lastEdit < 180;
  if (state.bundle && (state.dirty || (needsFullBake && !moving))) {
    const draft = state.dirty && moving;
    state.dirty = false;
    needsFullBake = draft;
    baker.setValues(state.values);
    const ms = baker.bake({ draft, measure: true });
    $('bake-ms').textContent = `${ms.toFixed(1)} ms`;
    $('bake-size').textContent = `${baker.lastBakeSize}²`;
  }
  preview.render();
  $('fps').textContent = preview.fps.toFixed(0);
  updateThumbLabels();
  requestAnimationFrame(frame);
}

let thumbKey = '';
function updateThumbLabels() {
  const key = preview.thumbRects.map((r) => `${r.x},${r.size},${r.view === preview.view}`).join('|');
  if (key === thumbKey) return;
  thumbKey = key;
  $('thumb-labels').innerHTML = preview.thumbRects
    .map((r) => {
      const label = THUMBS.find((t) => t.view === r.view)?.label ?? r.view;
      return `<span class="${r.view === preview.view ? 'active' : ''}" style="left:${r.x}px;width:${r.size}px;bottom:${r.y + r.size + 3}px">${label}</span>`;
    })
    .join('');
}

async function start() {
  resize();
  renderPalettes();
  const shared = location.hash.startsWith('#s=') ? decodeShare(location.hash.slice(3)) : null;
  const variant = shared && index.variants.some((v) => v.id === shared.variant) ? shared.variant : index.defaultVariant;
  const bundle = await loadBuildBundle(variant);
  await useBundle(bundle, shared ? shared.values : defaultValues(bundle.manifest));
  requestAnimationFrame(frame);
  readyResolve();
  // Only probe for the local bridge automatically when the app itself is local;
  // on the public site the user opts in (browsers may ask about local network
  // access when a public page contacts 127.0.0.1).
  const local = ['127.0.0.1', 'localhost', ''].includes(location.hostname) || new URLSearchParams(location.search).has('bridge');
  if (local) bridge.connect();
  else setBridgeStatus(null, true);
}
start();

// Hooks for the automated browser tests (harmless in normal use).
declare global {
  interface Window {
    __tbl: unknown;
  }
}
window.__tbl = {
  ready,
  state: () => ({ variant: state.variant, values: state.values, source: state.bundle?.source, bakeMs: baker.lastBakeMs, size: baker.size }),
  async mean(size = 64) {
    baker.setValues(state.values);
    const m = await baker.exportMaps(size);
    const n = size * size;
    const acc = { albedo: [0, 0, 0], normal: [0, 0, 0], roughness: 0, ao: 0, height: 0, metallic: 0 };
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        acc.albedo[k] += m.albedo[i * 4 + k] / 255 / n;
        acc.normal[k] += m.normal[i * 4 + k] / 255 / n;
      }
      acc.roughness += m.roughness[i] / n;
      acc.ao += m.ao[i] / n;
      acc.height += m.height[i] / n;
      acc.metallic += m.metallic[i] / n;
    }
    return acc;
  },
  setValue(id: string, v: number | RGB[]) {
    state.values[id] = v;
    renderControls();
    markDirty(false);
  },
  selectVariant,

  async zipBase64(size: number) {
    const zip = await browserZip(size);
    let s = '';
    for (let i = 0; i < zip.length; i += 0x8000) s += String.fromCharCode(...zip.subarray(i, i + 0x8000));
    return btoa(s);
  },
};
