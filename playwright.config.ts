import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // Audio-heavy specs contend over the audio thread when run in parallel
  // (observed cross-process AudioContext flakiness); serial is reliable.
  workers: 1,
  use: {
    baseURL: 'http://localhost:4173',
    launchOptions: {
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    },
  },
  webServer: {
    command: 'pnpm build && pnpm preview',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
