# Teal Bricks Live

**Edit a Material Maker material in real time in the browser, then export it for Blender.**

Live demo: **https://notsoweird101.github.io/teal-bricks-live/**

![Teal Bricks Live](docs/screenshot.png)

This app is built on the teal bricks material from `material_demo/`, which is Material Maker's
*bricks* sample recoloured teal. The browser doesn't use pre-baked textures or a re-implementation of the graph.
It runs **the shader code Material Maker generates from the graph**, with every parameter left as a
live GPU uniform. Moving a slider re-bakes the albedo, normal, roughness, AO and height maps on the GPU,
and the 3D preview updates on the next frame.

## How Material Maker is used

| Stage | What happens | Material Maker's part |
| --- | --- | --- |
| **Build** (`npm run mm:export`) | The Material Maker CLI exports the graph once for each of the sample's six brick patterns. | A custom export target, [`Web/WebGL2 Live`](material-maker/export-target/material_export_web_webgl2_live.mme), outputs GLSL in which parameters stay uniforms. Material Maker's own Godot targets turn them into constants (`float_uniform_to_const`). |
| **Runtime** (browser) | `src/baker.ts` compiles that GLSL with WebGL2, renders it into render targets and feeds them to a Three.js PBR material. Each control maps to a uniform name Material Maker generated, such as `p_o148327368947_rows`. | The shader code is Material Maker's. |
| **Live link** (`npm run live`) | A small local server watches `teal_bricks.ptex`. When you save the graph in Material Maker, the server re-runs the CLI export and pushes the new shader to every open tab over SSE, which hot-swaps it. | Material Maker is the editor and the compiler. |
| **Exact bake** | **Bake with Material Maker** writes the browser's current settings into the graph. It then runs Material Maker's own **Blender** export (PNG + EXR) and downloads the result as a ZIP. | Material Maker renders the final maps. |

### Parity check

`scripts/parity.mjs` bakes the same settings in two ways: in the browser, and with Material Maker's own Blender export.
It then compares the albedo and normal maps pixel by pixel. Latest run, at 1024 px:

| Case | Albedo mean / max difference | Normal mean / max difference |
| --- | --- | --- |
| Default, basket weave | 0.53 / 1 of 255 | 0.55 / 1 of 255 |
| Edited running bond: rows, columns, mortar, hue, saturation, normal strength, warp, both seeds, moss colours | 0.53 / 1 of 255 | 0.55 / 1 of 255 |
| Uneven stones: stone count, stone seed, height noise | 0.54 / 1 of 255 | 0.55 / 1 of 255 |

No pixel differs by more than 1/255, which is rounding. In the sheet below, each row shows the browser albedo, Material Maker albedo,
browser normal and Material Maker normal. The numbers are in [`artifacts/verification/parity`](artifacts/verification/parity/parity.json),
and every check run is listed in [`VERIFIED.md`](artifacts/verification/VERIFIED.md).

![Browser vs Material Maker](docs/parity.png)

## Features

- **Six brick patterns**, each a separate Material Maker export: basket weave, herringbone, running bond 1 and 2, Spanish bond and uneven stones.
- **About 24 live controls**: layout, a 6-stop brick gradient, mortar colours, hue, saturation and brightness, per-brick variation, grain, edge wear, height noise, normal strength, roughness, occlusion, metallic, and seeds.
- **Palettes**: teal (`material_demo`), the original terracotta from the Material Maker sample, moss, slate and sandstone.
- **Preview**: wall with displacement and self-shadowing, sphere, cube or pillar; adjustable tiling and depth; moving light. Click a map thumbnail to inspect it in 2D.
- **Responsive while dragging**: maps re-bake at half resolution while a slider moves, then at full resolution when it stops.
- **Blender ZIP from the browser** at 1K, 2K or 4K. It contains the albedo and normal (8-bit) and roughness, metallic, AO and height (16-bit PNG), named the way Node Wrangler expects. It also includes `load_in_blender.py` to build the material and the `.ptex` with your exact settings.
- **Share links** that store the pattern and every value in the URL.

## Running it

```sh
npm ci
npm run dev        # browser only, http://127.0.0.1:5311
```

With [Material Maker 1.8](https://www.materialmaker.org/) installed, use the live link:

```sh
npm run live       # builds, then serves the app and bridge at http://127.0.0.1:5310
```

Open `material-maker/teal_bricks.ptex` in Material Maker (**Open in Material Maker** does this). Edit the graph and press
**Ctrl/Cmd+S**: Material Maker re-exports the shader and the browser hot-swaps it in a few seconds. **Save to .ptex** goes the other way:
it writes the browser's settings into the graph file.

| Command | What it does |
| --- | --- |
| `npm run mm:export` | Re-export all six patterns with Material Maker into `src/generated/`. The output is committed, so CI and Pages don't need Material Maker. |
| `npm run bridge` | Bridge only (port 5310). Options: `--ptex <file>`, `--port <n>`, `--no-startup-export`. Use it with `npm run dev`, which proxies `/bridge`. |
| `npm test` | Unit tests: parsing the real Material Maker export, ptex editing, uniform mapping, PNG encoder. |
| `npm run test:e2e` | Browser tests against the production build (Chromium with Metal-backed WebGL, and WebKit). |
| `npm run test:bridge` | End-to-end test of the live link with the real Material Maker. It works on a scratch copy of the graph. |
| `node scripts/parity.mjs` | Compares browser bakes with Material Maker's own export. Needs Material Maker and `npm run preview`. |

The first CLI export copies the export target into Material Maker's user folder
(`~/Library/Application Support/material_maker_2/export_targets/` on macOS). After that it is also listed in Material Maker's own
export menu. Set `MATERIAL_MAKER=/path/to/executable` if Material Maker isn't in `/Applications`.

The public demo only contacts a local bridge after you click **Connect**. A public page that reaches `127.0.0.1` can trigger a
browser permission prompt. The bridge listens on `127.0.0.1` only, and it accepts browser requests only from localhost and the GitHub Pages origin.

## Layout

```
material-maker/
  teal_bricks.ptex                 the graph (Material Maker bricks sample, teal)
  controls.json                    which node parameters become app controls, palettes, patterns
  export-target/*.mme              the "Web/WebGL2 Live" export target
scripts/
  mm-lib.mjs                       CLI driver, GLSL parser, manifest builder
  export-shaders.mjs               build-time export of all patterns
  parity.mjs, png-decode.mjs       browser vs Material Maker comparison
shared/ptex.mjs                    writes settings back into a .ptex (browser + bridge)
bridge/server.mjs                  local live link (watch, re-export, SSE, bake, save, open)
src/
  baker.ts                         runs Material Maker's GLSL, bakes PBR maps, tiled 4K export
  preview.ts                       Three.js PBR preview and map views
  material.ts                      control values → Material Maker uniforms
  exporter.ts, png.ts              Blender ZIP and 8/16-bit PNG encoder
  generated/                       Material Maker output, one .glsl + .json per pattern
```

## Limits

- Graphs whose nodes need **buffers** (blur, buffered normal maps, and similar) can't run as a single live shader. The exporter rejects them and says which node to change. The teal bricks graph uses the unbuffered normal map, so it runs entirely as shader code.
- Changing node *structure* or an *enum* (such as the pattern) needs a new Material Maker export. The six patterns are pre-exported. Any other structural change goes through the live link.
- Material Maker writes roughness, metallic, AO and height as EXR. The browser ZIP uses 16-bit PNG for these, and the Material Maker bake gives the original EXRs.
- For each brick pattern, Material Maker 1.8 re-applies the sample's built-in preset when it opens a graph. When it saves your settings, the app also updates that preset so rows, columns and similar values aren't reset.
- Tested with Material Maker 1.8 on macOS (Apple Silicon), Chrome 156 and WebKit. Other platforms should work, but I haven't checked them.

## Credits

The graph is the *bricks* example from [Material Maker](https://github.com/RodZill4/material-maker) (MIT, © Rodolphe Suescun and contributors).
The teal recolour comes from this workspace's `material_demo`. The app code is MIT licensed.
