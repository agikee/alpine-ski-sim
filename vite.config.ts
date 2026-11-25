import { publishedFiles } from './server/published-files.mjs';
import { feedbackMiddleware } from './server/feedback-api.mjs';
import { openConfiguredFeedbackStore } from './server/feedback-store.mjs';
import { scheduleFeedbackMaintenance } from './server/forecast-schedule.mjs';
import { defineConfig } from 'vitest/config';
import { runnerTimeout } from './tests/runnerTimeout.ts';
import type { PreviewServer, ViteDevServer } from 'vite';

function attachFeedback(server: PreviewServer | ViteDevServer) {
  let opening: ReturnType<typeof openConfiguredFeedbackStore> | undefined;
  server.middlewares.use(publishedFiles());
  server.middlewares.use(feedbackMiddleware(() => {
    opening = openConfiguredFeedbackStore();
    return opening;
  }));
  const stop = scheduleFeedbackMaintenance();
  server.httpServer?.once('close', () => {
    stop();
    void opening?.then(db => db.close(), () => {}).catch(console.error);
  });
}

export default defineConfig({
  plugins: [{
    name: 'trail-reports',
    configureServer: attachFeedback,
    configurePreviewServer: attachFeedback,
  }],
  server: {
    port: 5189,
    strictPort: true,
  },
  test: {
    maxWorkers: 2,
    testTimeout: runnerTimeout(5_000, 30_000),
    setupFiles: ['./tests/setupSectors.ts'],
  },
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
