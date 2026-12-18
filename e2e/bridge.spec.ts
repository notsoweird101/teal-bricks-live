import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { decodePng } from '../scripts/png-decode.mjs';

const PTEX = '.tmp/bridge-test.ptex';
const SHOTS = 'artifacts/verification/bridge';
mkdirSync(SHOTS, { recursive: true });

async function open(page: Page) {
  await page.goto('./');
  await page.waitForFunction(() => (window as any).__tbl);
  await page.evaluate(() => (window as any).__tbl.ready);
  await expect(page.locator('#bridge-status')).toContainText('Material Maker 1.8 connected');
}

const meanAlbedo = (page: Page): Promise<number[]> => page.evaluate(async () => (await (window as any).__tbl.mean(32)).albedo);

test.describe.configure({ mode: 'serial' });

test('connects to Material Maker and offers the graph on disk', async ({ page }) => {
  await open(page);
  // The bridge exports the graph once at start-up; it appears in the pattern menu.
  await expect(page.locator('#pattern option[value="live"]')).toHaveCount(1);
  await expect(page.locator('#mm-bake')).toBeEnabled();
  await page.screenshot({ path: path.join(SHOTS, 'connected.png') });
});

test('saving the graph re-exports it with Material Maker and hot-swaps the shader', async ({ page }) => {
  await open(page);
  await expect(page.locator('#pattern option[value="live"]')).toHaveCount(1);
  await expect(page.locator('#bridge-status')).toContainText('watching');
  const before = await meanAlbedo(page);
  // Simulate editing in Material Maker: recolour the bricks red and switch the
  // sample's Pattern menu to Herringbone, then save the file.
  const ptex = JSON.parse(readFileSync(PTEX, 'utf8'));
  const grad = ptex.nodes.find((n: any) => n.name === 'colorize_1').parameters.gradient;
  grad.points.forEach((p: any, i: number) => Object.assign(p, { r: 0.55 + 0.05 * (i % 2), g: 0.08, b: 0.05 }));
  writeFileSync(PTEX, JSON.stringify(ptex, null, '\t'));
  await expect(page.locator('#toast')).toContainText('shader hot-swapped');
  await expect(page.locator('#shader-status')).toContainText('Live graph from Material Maker');
  const after = await meanAlbedo(page);
  expect(after[0]).toBeGreaterThan(before[0] + 0.1);
  expect(after[0]).toBeGreaterThan(after[1] * 2);
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SHOTS, 'hot-swapped.png') });
});

test('Material Maker bakes the browser settings with its Blender export target', async ({ page }) => {
  await open(page);
  await page.selectOption('#pattern', 'running-bond');
  await expect(page.locator('#shader-status')).toContainText(/Running bond · \d+ live uniforms/);
  await page.selectOption('#export-size', '1024');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 240_000 }), page.locator('#mm-bake').click()]);
  expect(download.suggestedFilename()).toBe('teal_bricks_running-bond_1024_material-maker.zip');
  const zip = unzipSync(new Uint8Array(readFileSync(await download.path())));
  const names = Object.keys(zip).sort();
  expect(names).toEqual(
    expect.arrayContaining(['teal_bricks_albedo.png', 'teal_bricks_normal.png', 'teal_bricks_rough.exr', 'teal_bricks_displace.exr', 'teal_bricks.ptex']),
  );
  const albedo = decodePng(Buffer.from(zip['teal_bricks_albedo.png']));
  expect(albedo.width).toBe(1024);
  await expect(page.locator('#export-status')).toContainText('Material Maker bake finished');
});

test('saves the browser settings into the .ptex', async ({ page }) => {
  await open(page);
  await page.selectOption('#pattern', 'basket-weave');
  await expect(page.locator('#shader-status')).toContainText(/Basket weave · \d+ live uniforms/);
  await page.locator('[data-control="mortar"] input').fill('0.15');
  await page.locator('#mm-save').click();
  await expect(page.locator('#toast')).toContainText('Saved into');
  const ptex = JSON.parse(readFileSync(PTEX, 'utf8'));
  const bricks = ptex.nodes.find((n: any) => n.name === 'graph').nodes.find((n: any) => n.name === 'Bricks');
  expect(bricks.parameters.mortar).toBeCloseTo(0.15);
  // ...which Material Maker then re-exports and the page hot-swaps.
  await expect(page.locator('#shader-status')).toContainText('Live graph from Material Maker', { timeout: 180_000 });
});
