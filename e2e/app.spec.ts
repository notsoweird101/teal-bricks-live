import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { decodePng } from '../scripts/png-decode.mjs';

type Mean = { albedo: number[]; normal: number[]; roughness: number; ao: number; height: number; metallic: number };

const shots = (project: string) => {
  const dir = path.join('artifacts/verification/browser', project);
  mkdirSync(dir, { recursive: true });
  return dir;
};

async function open(page: Page, url = './') {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // The optional bridge is absent in these runs; its connection attempts are expected.
    if (m.type() === 'error' && !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text());
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__tbl);
  await page.evaluate(() => (window as any).__tbl.ready);
  await expect(page.locator('#shader-status')).toContainText('live uniforms');
  return errors;
}

const mean = (page: Page): Promise<Mean> => page.evaluate(() => (window as any).__tbl.mean(64));

test('compiles the Material Maker shader and renders the baked material', async ({ page }, info) => {
  const errors = await open(page);
  await expect(page.locator('#shader-source')).toContainText('Material Maker 1.8');
  await expect(page.locator('#bake-ms')).toHaveText(/\d+(\.\d)? ms/);
  const m = await mean(page);
  // Teal bricks: green/blue well above red, grey mortar, OpenGL normal map pointing out.
  expect(m.albedo[1]).toBeGreaterThan(m.albedo[0] * 1.8);
  expect(m.normal[2]).toBeGreaterThan(0.8);
  expect(m.roughness).toBeGreaterThan(0.7);
  expect(m.metallic).toBe(0);
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(shots(info.project.name), 'default.png') });
  expect(errors).toEqual([]);
});

test('sliders and palettes update the maps in real time', async ({ page }, info) => {
  await open(page);
  const before = await mean(page);
  await page.locator('.palette[data-palette="terracotta"]').click();
  await expect.poll(async () => (await mean(page)).albedo[0]).toBeGreaterThan(before.albedo[0] + 0.05);
  const red = await mean(page);
  expect(red.albedo[0]).toBeGreaterThan(red.albedo[1]);

  // Drive a real range input: Rows 2 -> 5 changes the brick layout (and the bake).
  const rows = page.locator('[data-control="rows"] input[type=range]');
  await rows.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-control="rows"] output')).toHaveText('5');
  await expect.poll(() => page.evaluate(() => (window as any).__tbl.state().values.rows)).toBe(5);
  const after = await mean(page);
  expect(Math.abs(after.height - red.height) + Math.abs(after.albedo[0] - red.albedo[0])).toBeGreaterThan(0.002);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(shots(info.project.name), 'terracotta-rows5.png') });
});

test('pattern menu swaps to another Material Maker export', async ({ page }, info) => {
  await open(page);
  await page.selectOption('#pattern', 'uneven');
  await expect(page.locator('#shader-status')).toContainText(/Uneven stones · \d+ live uniforms/);
  await expect(page.locator('[data-control="rows"]')).toHaveCount(0);
  await expect(page.locator('[data-control="voronoiScale"]')).toHaveCount(1);
  await page.selectOption('#pattern', 'herringbone');
  await expect(page.locator('#shader-status')).toContainText(/Herringbone · \d+ live uniforms/);
  await page.locator('[data-mesh="sphere"]').click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(shots(info.project.name), 'herringbone-sphere.png') });
});

test('map thumbnails open the 2D map view', async ({ page }, info) => {
  await open(page);
  const box = (await page.locator('#view').boundingBox())!;
  // Second thumbnail (normal) sits 12px from the left/bottom edge.
  await page.mouse.click(box.x + 12 + 92 + 8 + 30, box.y + box.height - 12 - 30);
  await expect(page.locator('#view-label')).toContainText('normal map');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots(info.project.name), 'normal-map-view.png') });
});

test('downloads a Blender-ready ZIP baked in the browser', async ({ page }) => {
  await open(page);
  await page.locator('[data-control="hue"] input').fill('0.1');
  await page.selectOption('#export-size', '1024');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  expect(download.suggestedFilename()).toBe('teal_bricks_basket-weave_1024.zip');
  const zip = unzipSync(new Uint8Array(readFileSync(await download.path())));
  expect(Object.keys(zip).sort()).toEqual(
    [
      'README.txt',
      'load_in_blender.py',
      'teal_bricks.ptex',
      'teal_bricks_albedo.png',
      'teal_bricks_displace.png',
      'teal_bricks_metal.png',
      'teal_bricks_normal.png',
      'teal_bricks_occlusion.png',
      'teal_bricks_rough.png',
    ].sort(),
  );
  const albedo = decodePng(Buffer.from(zip['teal_bricks_albedo.png']));
  expect([albedo.width, albedo.height, albedo.depth]).toEqual([1024, 1024, 8]);
  const height = decodePng(Buffer.from(zip['teal_bricks_displace.png']));
  expect(height.depth).toBe(16);
  const ptex = JSON.parse(new TextDecoder().decode(zip['teal_bricks.ptex']));
  expect(ptex.nodes.find((n: any) => n.name === '_2_2').parameters.param1).toBeCloseTo(0.1);
  expect(new TextDecoder().decode(zip['load_in_blender.py'])).toContain('NAME = "teal_bricks"');
  await expect(page.locator('#export-status')).toContainText('Browser bake');
});

test('share links restore the exact settings', async ({ page, context }) => {
  await open(page);
  await page.locator('[data-control="mortar"] input').fill('0.12');
  await page.selectOption('#pattern', 'spanish-bond');
  await expect(page.locator('#shader-status')).toContainText(/Spanish bond · \d+ live uniforms/);
  await page.locator('#share').click();
  const url = page.url();
  expect(url).toContain('#s=');
  const page2 = await context.newPage();
  await open(page2, url);
  const s = await page2.evaluate(() => (window as any).__tbl.state());
  expect(s.variant).toBe('spanish-bond');
});

test('bridge controls stay disabled without Material Maker', async ({ page }) => {
  await open(page);
  await expect(page.locator('#bridge-status')).toContainText(/offline|browser only/);
  await expect(page.locator('#mm-bake')).toBeDisabled();
  await expect(page.locator('#mm-open')).toBeDisabled();
});
