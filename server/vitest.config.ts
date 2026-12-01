import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // DB tests share one test database and reset tables between tests.
    fileParallelism: false,
    testTimeout: 15_000,
  },
})
