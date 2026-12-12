import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// У сайта свой корень. Локальный плагин захвата здесь даже не загружается.
export default defineConfig({
  root: 'web',
  publicDir: '../public',
  plugins: [vue()],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    outDir: '../dist-web',
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
})
