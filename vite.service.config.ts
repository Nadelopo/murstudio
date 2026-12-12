import { defineConfig } from 'vite'

export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'web/server/main.ts',
    target: 'node22',
    outDir: 'dist-service',
    rollupOptions: { external: ['ws'] },
  },
})
