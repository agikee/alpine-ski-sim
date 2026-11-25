import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.e2e.mjs',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  use: {
    channel: 'chromium',
    viewport: { width: 960, height: 640 },
    baseURL: 'http://localhost:5189',
    launchOptions: {
      args: process.platform === 'linux' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
    },
  },
});
