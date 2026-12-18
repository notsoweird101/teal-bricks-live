# Verification — 18 Dec 2026

Host: MacBook (Apple M2, macOS), Material Maker 1.8, Node 24.14, Chrome for Testing 156 (ANGLE/Metal), Playwright WebKit, Blender 5.3.1.
The host was heavily loaded by other jobs throughout (load average 14–16), so all timings are pessimistic.

## Material Maker export

- `npm run mm:export`: Material Maker's CLI exported all six patterns through the custom `Web/WebGL2 Live` target.
  Each export took 2.8–8.5 s and produced 44 uniforms. Basket weave, herringbone, both running bonds and Spanish bond expose 24 controls each; uneven stones exposes 18.
- The generated GLSL compiles in WebGL2 in Chromium and WebKit with no edits beyond removing uniform initialisers.

## Parity with Material Maker's own Blender export (`scripts/parity.mjs`, 1024 px)

| Case | Albedo mean / max abs diff | Normal mean / max abs diff | Pixels > 8/255 |
| --- | --- | --- | --- |
| default-basket-weave | 0.529 / 1 | 0.550 / 1 | 0 % |
| edited-running-bond (10 edited controls incl. seeds, colours, layout) | 0.532 / 1 | 0.549 / 1 | 0 % |
| uneven-stones (stone count, stone seed, height noise) | 0.535 / 1 | 0.550 / 1 | 0 % |

The first run caught two real bugs, both now fixed and covered by tests:
- Material Maker 1.8's CLI takes the export size from `--size`, not from the Material node.
- Material Maker re-applies the sample's Pattern preset when it opens a file, which reset rows and columns. Settings are now also written into that preset (`syncConfiguration`).

Sheet: [`docs/parity.png`](../../docs/parity.png). Numbers: [`parity/parity.json`](parity/parity.json).

## Automated tests

- `npm test`: **22 / 22** unit tests pass. They cover parsing the real Material Maker export (fixture), manifest/uniform mapping, ptex editing including remote parameters, seeds and preset sync, share links and sanitising, and the 8/16-bit PNG encoder.
- `npm run test:e2e`: **14 / 14** pass, 7 in Chromium and 7 in WebKit, against the production build:
  - shader compiles and renders
  - palette and keyboard-driven slider change the baked maps
  - pattern swap loads another Material Maker export
  - 2D map view
  - browser ZIP has 9 files, 1024 px, 16-bit height, the settings in the `.ptex` and a Blender script
  - share link restores the pattern
  - bridge controls are disabled offline
  - no unexpected console errors
- `npm run test:bridge`: **4 / 4** pass with the real Material Maker:
  - start-up export (5.5 s)
  - editing and saving the graph file: Material Maker re-exported it in 3.3 s and the page hot-swapped the shader (albedo turned red)
  - **Bake with Material Maker**: Material Maker's Blender target produced 1024 px PNG + EXR in 3.8 s
  - **Save to .ptex**: wrote the mortar value, then Material Maker re-exported and the page hot-swapped
- Blender 5.3.1 (headless): `load_in_blender.py` from a browser ZIP built the material with 6 image textures (colour spaces correct, 16-bit data maps loaded as float), 10 links and displacement, and assigned it to the default cube without warnings.

## Public GitHub Pages site

- GitHub Actions ran `npm ci`, `npm test` and `npm run build`, then deployed with `actions/deploy-pages`. Both runs succeeded.
- `TBL_URL=https://notsoweird101.github.io/teal-bricks-live/ npm run test:e2e`: **14 / 14** passed on the live site (Chromium + WebKit) against commit `bfbcf74`.
  The live page serves the same bundle as the local build (`index-BfGRiuFk.js`).
- The first live run caught a real race in WebKit: a download started before the next animation frame used the previous slider value.
  The export path now applies the latest values first. The fix is pushed and re-tested.

## Performance (loaded host)

- Full 1024² bake of all four map passes: about 40–100 ms measured with a GPU sync. Slider drags bake at 512², and the view renders at about 60 fps between bakes.
- 1024 px browser ZIP: about 2.1–2.6 s. Material Maker's own CLI bake of the same maps: 3.8–23 s, depending on load.

## Not verified

- Physical iOS/Android devices, Firefox, Windows/Linux Material Maker builds.
- The Chrome "local network access" prompt when the public Pages site connects to a local bridge (the opt-in **Connect** button exists for this reason).

## Screenshots

`browser/chromium/*.png`, `browser/webkit/*.png`, `bridge/*.png`.
