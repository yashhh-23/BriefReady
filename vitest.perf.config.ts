import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { globals: false, environment: 'node', include: ['tests/perf/**/*.bench.test.ts'] },
});
