import { defineConfig } from '@playwright/test';

const host = '127.0.0.1';
const port = process.env.PLAYWRIGHT_PORT ?? '4173';
const baseURL = `http://${host}:${port}`;

export default defineConfig({
  testDir: 'e2e',
  // Audio-heavy specs contend over the audio thread when run in parallel
  // (observed cross-process AudioContext flakiness); serial is reliable.
  workers: 1,
  use: {
    baseURL,
    launchOptions: {
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    },
  },
  webServer: {
    command: `pnpm build && pnpm preview --host ${host} --port ${port} --strictPort`,
    url: baseURL,
    // Reusing an arbitrary server can silently run this suite against a
    // different Vite project that happens to occupy the same port.
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
