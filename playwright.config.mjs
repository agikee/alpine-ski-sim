import { defineConfig } from '@playwright/test';

const softwareRenderer = process.platform === 'linux';
const hosted = softwareRenderer && process.env.CI === 'true';

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.e2e.mjs',
  workers: 1,
  retries: hosted ? 1 : 0,
  // Software WebGL can make several successful interactions add up to minutes.
  // Bound each interaction separately so a blocked control fails at its own step.
  timeout: hosted ? 180_000 : 60_000,
  expect: { timeout: hosted ? 30_000 : 20_000 },
  use: {
    channel: 'chromium',
    viewport: { width: 960, height: 640 },
    // Keep the same CSS viewport and reduce the pixels rasterized by SwiftShader.
    deviceScaleFactor: hosted ? 0.5 : 1,
    screenshot: hosted ? 'only-on-failure' : 'off',
    trace: hosted ? 'on-first-retry' : 'off',
    ...(hosted && { actionTimeout: 45_000, navigationTimeout: 60_000 }),
    baseURL: 'http://localhost:5189',
    launchOptions: {
      args: softwareRenderer ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
    },
  },
});
