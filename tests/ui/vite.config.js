import { fileURLToPath } from 'node:url';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// Exercise the real page and server load function with a local set of trips.
export default defineConfig({
  plugins: [sveltekit({ outDir: '.cache/ui-kit' })],
  cacheDir: '.cache/ui-vite',
  resolve: {
    alias: {
      '#lib/server/database/trips.js': fileURLToPath(new URL('./sample-trips.js', import.meta.url))
    }
  }
});
