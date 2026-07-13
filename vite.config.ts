/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { configDefaults } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  /*
   * GitHub Pages serves a project site from /<repo>/, not from /, so every asset
   * URL — including the bundled .mp3 paths baked into the track registry — has to
   * be prefixed. The prefix comes from the ENVIRONMENT rather than a literal here:
   * the deploy workflow derives it from the repository name, so a fork, a rename,
   * or a move to a custom domain needs no code change. Unset (dev, preview, e2e,
   * any other host) it stays '/'.
   */
  base: process.env.VITE_BASE ?? '/',
  build: { chunkSizeWarningLimit: 4000 },
  test: {
    environment: 'node',
    // e2e/ holds Playwright specs, which must not run under Vitest.
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
});
