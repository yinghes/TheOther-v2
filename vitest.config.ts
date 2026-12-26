import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __APP_VERSION__: '"2.1.0"',
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
