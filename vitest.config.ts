import { mergeConfig, defineConfig } from 'vitest/config'
import viteConfig from './vite.config'

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      fileParallelism: false,
      retry: 2,
      testTimeout: 60_000
    }
  })
)
