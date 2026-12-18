import { defineConfig, devices } from '@playwright/test';

// Browser checks against the production build (vite preview). WebGL runs on the
// real GPU in headed-equivalent mode via ANGLE/Metal on macOS.
const gpuArgs = ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'];

export default defineConfig({
  testDir: 'e2e',
  testIgnore: ['**/bridge.spec.ts'],
  timeout: 120_000,
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.TBL_URL ?? 'http://127.0.0.1:5312/',
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  },
  webServer: process.env.TBL_URL
    ? undefined
    : { command: 'npx vite preview', url: 'http://127.0.0.1:5312/', reuseExistingServer: true, timeout: 120_000 },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, launchOptions: { args: gpuArgs } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
});
