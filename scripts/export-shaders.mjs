#!/usr/bin/env node
// Regenerate src/generated/* by running Material Maker once per brick pattern.
//   npm run mm:export            (all patterns)
//   npm run mm:export -- uneven  (selected pattern ids)
// Requires Material Maker 1.8+. The generated files are committed so the web
// build (and GitHub Pages) does not need Material Maker installed.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CONTROLS_PATH,
  PTEX_PATH,
  ROOT,
  applyVariant,
  buildManifest,
  exportLiveGlsl,
  loadJson,
  materialMakerVersion,
  parseLiveGlsl,
  toWebGLChunk,
} from './mm-lib.mjs';

const OUT = path.join(ROOT, 'src/generated');
const spec = await loadJson(CONTROLS_PATH);
const version = await materialMakerVersion();
if (!version) {
  console.error('Material Maker not found. Install it or set MATERIAL_MAKER=/path/to/executable.');
  process.exit(1);
}
const wanted = process.argv.slice(2);
const variants = spec.variants.options.filter((o) => !wanted.length || wanted.includes(o.id));
await mkdir(OUT, { recursive: true });

for (const variant of variants) {
  const ptex = applyVariant(await loadJson(PTEX_PATH), spec, variant.index);
  process.stdout.write(`Material Maker ${version}: exporting "${variant.label}"... `);
  const { glsl, seconds } = await exportLiveGlsl(ptex);
  const parsed = parseLiveGlsl(glsl);
  const chunk = toWebGLChunk(parsed);
  const manifest = buildManifest({ parsed, ptex, spec, variant, materialMakerVersion: version });
  await writeFile(path.join(OUT, `${variant.id}.glsl`), chunk);
  await writeFile(path.join(OUT, `${variant.id}.json`), JSON.stringify(manifest, null, 1) + '\n');
  console.log(
    `${seconds.toFixed(1)} s, ${parsed.uniforms.length} uniforms, ${manifest.controls.length} controls` +
      (manifest.unavailableControls.length ? ` (not in this pattern: ${manifest.unavailableControls.join(', ')})` : ''),
  );
}

const index = {
  material: spec.material,
  materialMakerVersion: version,
  target: 'Web/WebGL2 Live',
  defaultVariant: spec.variants.options.find((o) => o.index === spec.variants.default).id,
  variants: spec.variants.options,
  groups: spec.groups,
  palettes: spec.palettes,
};
await writeFile(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1) + '\n');
console.log(`Wrote ${path.relative(ROOT, OUT)}/`);
