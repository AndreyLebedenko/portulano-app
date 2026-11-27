import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        // Test-only values: the owner key is a secret in production (wrangler secret put OWNER_KEY).
        bindings: { OWNER_KEY: 'test-owner-key' },
      },
    }),
  ],
  test: { include: ['test/**/*.test.ts'] },
});
