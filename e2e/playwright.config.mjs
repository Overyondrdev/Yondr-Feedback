// End-to-end tests against the STAGING twin (https://staging-feedback.overyondrdev.com), never the live tool.
//   STAGING_TEST_SESSION_KEY=... npm run e2e:staging
// The key is a staging CI key (README "Staging"). global-setup.mjs empties staging and recreates the test people first,
// so every run starts from the same state. Traces are off: they would record the test sessions.
// E2E_CHROME=/path/to/chrome uses an installed Chrome instead of Playwright's download (e.g. in a Claude cloud session).
import { defineConfig } from '@playwright/test';
import { BASE, launch } from './helpers.mjs';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  globalSetup: './global-setup.mjs',
  globalTeardown: './global-teardown.mjs',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  use: {
    baseURL: BASE,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    viewport: { width: 1280, height: 900 },
    ...launch,
    // Inside a Claude cloud session, browser traffic must go through the session's proxy; CI has none.
    ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}),
  },
});
