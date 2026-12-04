import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'
import path from 'path'

const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? 'file:./test.db'

export default defineConfig({
  plugins: [tsconfigPaths()],
  // tsconfig keeps jsx: preserve for Next; tests that render a component need oxc to compile JSX.
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    testTimeout: 10_000,
    // Integration suites share one SQLite file — parallel files cause write contention
    fileParallelism: false,
    env: { DATABASE_URL: testDatabaseUrl },
    globalSetup: ['./tests/global-setup.ts'],
    // A finished libsql transaction's connection is closed instead of left to the GC, whose finalizer can crash the worker.
    setupFiles: ['./tests/setup/libsql-transaction-close.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
