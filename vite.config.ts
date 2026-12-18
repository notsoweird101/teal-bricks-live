import { defineConfig } from 'vitest/config';

// base './' lets the same build run from GitHub Pages (/teal-bricks-live/),
// from the local bridge (/) or from a file server.
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5311,
    strictPort: true,
    // `npm run bridge` in another terminal makes Material Maker features work in dev.
    proxy: { '/bridge': 'http://127.0.0.1:5310' },
  },
  preview: { host: '127.0.0.1', port: 5312, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
