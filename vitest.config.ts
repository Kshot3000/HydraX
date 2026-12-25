import { configDefaults, defineConfig } from 'vitest/config'

// Tests in test/node need Docker, so they only run through `npm run test:node`.
export default defineConfig(({ mode }) => ({
  test: mode === 'node' ? { include: ['test/node/**/*.test.ts'] } : { exclude: [...configDefaults.exclude, 'test/node/**'] },
}))
