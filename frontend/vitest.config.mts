import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Component tests run in jsdom with the same `@/` alias the Next app uses.
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.tsx'],
    restoreMocks: true,
  },
});
