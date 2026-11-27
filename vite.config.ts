import { defineConfig } from 'vitest/config';
import { appVersion, projectRoot, pwaPlugin } from './build/pwaBuild.mjs';

const version = appVersion();

export default defineConfig({
  // Relative base: the build works from any sub-path (GitHub Pages: /portulano-site/).
  base: './',
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [pwaPlugin(version)],
  build: {
    // Two pages in one build: the app (index.html) and the page of viewers of a show (view.html, step 9.3; its own small bundle).
    rollupOptions: { input: { main: `${projectRoot()}/index.html`, view: `${projectRoot()}/view.html` } },
  },
  server: { host: true, port: 5173 },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
