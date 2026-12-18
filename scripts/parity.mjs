#!/usr/bin/env node
// Parity check: the browser's GPU bake versus Material Maker's own "Blender"
// export for the same settings. Needs Material Maker and a running app
// (npm run preview, or TBL_URL=...). Writes artifacts/verification/parity/.
//   node scripts/parity.mjs
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright';
import { CONTROLS_PATH, PTEX_PATH, ROOT, applySettings, exportPtex, loadJson, setExportSize } from './mm-lib.mjs';
import { compareRgb, decodePng } from './png-decode.mjs';

const URL = process.env.TBL_URL ?? 'http://127.0.0.1:5312/';
const SIZE = Number(process.env.TBL_PARITY_SIZE ?? 1024);
const OUT = path.join(ROOT, 'artifacts/verification/parity');
const spec = await loadJson(CONTROLS_PATH);

const moss = [[0.12, 0.18, 0.05], [0.3, 0.42, 0.13], [0.1, 0.16, 0.05], [0.41, 0.53, 0.23], [0.22, 0.25, 0.17], [0.3, 0.42, 0.13]];
const CASES = [
  { name: 'default-basket-weave', variant: 'basket-weave', overrides: {} },
  {
    name: 'edited-running-bond',
    variant: 'running-bond',
    overrides: { rows: 6, columns: 3, mortar: 0.08, hue: 0.06, saturation: 1.3, normalStrength: 2.2, warp: 0.07, brickSeed: 12345, noiseSeed: 777, brickColours: moss },
  },
  { name: 'uneven-stones', variant: 'uneven', overrides: { voronoiScale: 6, voronoiSeed: 4242, heightNoise: 0.3 } },
];

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(URL);
await page.waitForFunction(() => window.__tbl);
await page.evaluate(() => window.__tbl.ready);

await rm(OUT, { recursive: true, force: true });
const report = { size: SIZE, url: URL, date: new Date().toISOString(), cases: [] };
for (const c of CASES) {
  // Browser bake
  await page.evaluate(async ({ variant, overrides }) => {
    await window.__tbl.selectVariant(variant);
    for (const [k, v] of Object.entries(overrides)) window.__tbl.setValue(k, v);
  }, c);
  const values = await page.evaluate(() => window.__tbl.state().values);
  const t0 = Date.now();
  const b64 = await page.evaluate((s) => window.__tbl.zipBase64(s), SIZE);
  const browserSeconds = (Date.now() - t0) / 1000;
  const zip = unzipSync(new Uint8Array(Buffer.from(b64, 'base64')));

  // Material Maker bake of the same settings
  const manifest = await loadJson(path.join(ROOT, 'src/generated', `${c.variant}.json`));
  const ptex = await loadJson(PTEX_PATH);
  applySettings(ptex, spec, manifest, values);
  setExportSize(ptex, SIZE);
  const mm = await exportPtex(ptex, 'Blender', { timeoutMs: 600_000, size: SIZE });
  const dir = path.join(OUT, c.name);
  await mkdir(dir, { recursive: true });
  const result = { name: c.name, variant: c.variant, overrides: Object.keys(c.overrides), browserSeconds, materialMakerSeconds: mm.seconds, maps: {} };
  for (const map of ['albedo', 'normal']) {
    const ours = Buffer.from(zip[`teal_bricks_${map}.png`]);
    const theirs = await readFile(`${mm.prefix}_${map}.png`);
    await writeFile(path.join(dir, `browser_${map}.png`), ours);
    await writeFile(path.join(dir, `material-maker_${map}.png`), theirs);
    result.maps[map] = compareRgb(decodePng(ours), decodePng(theirs));
  }
  await rm(mm.work, { recursive: true, force: true });
  report.cases.push(result);
  const fmt = (m) => `mean |diff| ${m.meanAbs.toFixed(3)}/255, max ${m.maxAbs.toFixed(0)}, >8: ${(m.overThreshold * 100).toFixed(3)}%`;
  console.log(`${c.name}: albedo ${fmt(result.maps.albedo)} | normal ${fmt(result.maps.normal)} (browser ${browserSeconds.toFixed(1)} s, MM ${mm.seconds.toFixed(1)} s)`);
}
await writeFile(path.join(OUT, 'parity.json'), JSON.stringify(report, null, 2) + '\n');
await browser.close();
