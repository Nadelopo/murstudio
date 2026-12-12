import { defineConfig } from 'vite'

export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'server/main.ts',
    target: 'node22',
    outDir: 'dist-studio',
    rollupOptions: { external: ['ws', 'playwright-core'] },
  },
})
