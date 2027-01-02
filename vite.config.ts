import { clientCatalogTrim } from './scripts/client-catalog-trim.mjs';
import { landingDirectory } from './scripts/landing-directory.mjs';
import { defineConfig } from 'vitest/config';
import { runnerTimeout } from './tests/runnerTimeout.ts';
export default defineConfig({
  plugins: [
    clientCatalogTrim(),
    landingDirectory(),
    {
      name: 'status-route',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url === '/status') req.url = '/status.html';
          next();
        });
      },
    },
  ],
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
  worker: {
    format: 'es',
    plugins: () => [clientCatalogTrim()],
  },
  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep all stylesheets in their natural entry chunk so CSS import order
          // (`./style.css` followed by `./ui/mountain-atlas.css`) is never inverted.
          if (/\.css(?:$|\?)/.test(id)) return undefined;
          if (id.includes('vite/preload-helper')) return 'vite-preload';
          if (
            id.includes('node_modules/three') &&
            !id.includes('examples/jsm/postprocessing') &&
            !id.includes('examples/jsm/shaders')
          ) return 'three-vendor';
          if (id.includes('src/sim/resorts/bakedSectors')) return 'resort-sectors-all';
          if (
            id.includes('src/sim/resorts/generated/imported-resorts.json') ||
            id.includes('src/sim/resorts/generated/mapped-profiles.json') ||
            id.includes('config/mapped-resorts.json')
          ) {
            return 'resort-catalog';
          }
          if (
            id.includes('/src/render/') &&
            !id.includes('MappedMountain.ts') &&
            !id.includes('PostProcessingPipeline.ts') &&
            !id.includes('SnapshotCardExporter.ts')
          ) {
            return 'render-engine';
          }
          if (
            id.includes('/src/ui/') &&
            !id.includes('ResortNetworkMap.ts') &&
            !id.includes('TrailReportForm.ts') &&
            !id.includes('ReportSignIn.ts') &&
            !id.includes('pointForecastView.ts') &&
            !id.includes('UndoToast.ts') &&
            !id.includes('ScaleGuideRenderer.ts') &&
            !id.includes('CompareWidgets.ts') &&
            !id.includes('DayPlanPanel.ts') &&
            !id.includes('AlpineTelemetryWidgets.ts') &&
            !id.includes('HourlyForecastChart.ts') &&
            !id.includes('ResortBrowseController.ts') &&
            !id.includes('ForecastPilot.ts') &&
            !id.includes('PassDirectory.ts')
          ) {
            return 'alpine-hud';
          }
          if (
            id.includes('/src/sim/') &&
            !id.includes('/src/sim/resorts/sectors/') &&
            !id.includes('/src/sim/resorts/mapped-sectors/') &&
            !id.includes('/src/sim/resorts/generated/') &&
            !id.includes('ResortPhysicsBenchmark.ts') &&
            !id.includes('resortBenchmark.worker.ts') &&
            !id.includes('resortNetwork.ts') &&
            !id.includes('networkSector.ts') &&
            !id.includes('landscape.ts')
          ) {
            return 'sim-engine';
          }
          return undefined;
        },
      },
    },
  },
});
