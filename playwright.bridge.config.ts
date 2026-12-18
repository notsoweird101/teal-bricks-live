import { defineConfig, devices } from '@playwright/test';

// End-to-end checks of the live Material Maker link. Requires Material Maker
// and a built app (npm run build). The bridge watches a scratch copy of the
// graph so the tests never modify material-maker/teal_bricks.ptex.
export default defineConfig({
  testDir: 'e2e',
  testMatch: ['bridge.spec.ts'],
  timeout: 300_000,
  expect: { timeout: 120_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:5330/', viewport: { width: 1440, height: 900 }, acceptDownloads: true },
  webServer: {
    command: 'mkdir -p .tmp && cp material-maker/teal_bricks.ptex .tmp/bridge-test.ptex && node bridge/server.mjs --port 5330 --ptex .tmp/bridge-test.ptex',
    url: 'http://127.0.0.1:5330/bridge/status',
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } } },
  ],
});
