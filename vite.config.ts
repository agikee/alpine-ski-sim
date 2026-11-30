import { landingDirectory } from './scripts/landing-directory.mjs';
import { defineConfig } from 'vitest/config';
import { runnerTimeout } from './tests/runnerTimeout.ts';
export default defineConfig({
  plugins: [landingDirectory()],
  server: {
    port: 5189,
    strictPort: true,
    proxy: { '/api/': 'http://127.0.0.1:5191', '/forecasts/': 'http://127.0.0.1:5191' },
  },
  test: {
    maxWorkers: 2,
    testTimeout: runnerTimeout(5_000, 30_000),
    setupFiles: ['./tests/setupSectors.ts'],
  },
  worker: { format: 'es' },
  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three-vendor';
          if (id.includes('src/sim/resorts/bakedSectors')) return 'resort-sectors-all';
          return undefined;
        },
      },
    },
  },
});
