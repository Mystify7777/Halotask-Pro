import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false,
    testTimeout: 30000,
    // beforeAll hooks cold-import the whole app (vi.resetModules + dynamic import); under a full parallel run
    // that exceeded the 10s default hook timeout. Same budget as a test.
    hookTimeout: 30000,
  },
});