import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // The WebAssembly runtime loads its own files and must not be transformed.
    server: { deps: { external: [/resources\/model\//] } },
  },
})
