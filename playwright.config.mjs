import { defineConfig } from '@playwright/test';

const softwareRenderer = process.platform === 'linux';
const hosted = softwareRenderer && process.env.CI === 'true';

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.e2e.mjs',
  workers: 1,
  timeout: hosted ? 120_000 : 60_000,
  expect: { timeout: hosted ? 30_000 : 20_000 },
  use: {
    channel: 'chromium',
    viewport: { width: 960, height: 640 },
    // Keep the same CSS viewport and reduce the pixels rasterized by SwiftShader.
    deviceScaleFactor: hosted ? 0.5 : 1,
    screenshot: hosted ? 'only-on-failure' : 'off',
    baseURL: 'http://localhost:5189',
    launchOptions: {
      args: softwareRenderer ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
    },
  },
});
