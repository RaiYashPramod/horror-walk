import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Tests over hundreds of mazes set a longer one of their own.
    testTimeout: 30_000,
  },
})
