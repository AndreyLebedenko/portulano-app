import { defineConfig } from 'vitest/config';
import { appVersion, pwaPlugin } from './build/pwaBuild.mjs';

const version = appVersion();

export default defineConfig({
  // Relative base: the build works from any sub-path (GitHub Pages: /portulano-site/).
  base: './',
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [pwaPlugin(version)],
  server: { host: true, port: 5173 },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
