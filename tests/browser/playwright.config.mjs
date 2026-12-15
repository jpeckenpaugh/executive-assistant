import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.env.EA_TEST_PORT || 4173);
const siteDir = process.env.EA_TEST_SITE_DIR || '_site';
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs/,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  outputDir: path.join(rootDir, 'test-results'),
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: path.join(rootDir, 'playwright-report'), open: 'never' }]]
    : [['list']],
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  webServer: {
    command: `bash scripts/package_pages.sh ${siteDir} && node tests/browser/static-server.mjs ${siteDir} ${port}`,
    cwd: rootDir,
    url: `${baseURL}/workspace.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000
  }
});
