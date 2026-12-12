import { gzipSync } from 'node:zlib'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// У сайта свой корень. Локальный плагин захвата здесь даже не загружается.
export default defineConfig(({ mode }) => ({
  root: 'web',
  publicDir: '../public',
  plugins: [
    vue(),
    {
      name: 'precompress-wasm',
      apply: 'build',
      enforce: 'post',
      generateBundle(_, bundle) {
        for (const asset of Object.values(bundle)) {
          if (asset.type !== 'asset' || !asset.fileName.endsWith('.wasm')) continue

          this.emitFile({
            type: 'asset',
            fileName: asset.fileName + '.gz',
            source: gzipSync(asset.source, { level: 9 }),
          })
        }
      },
    },
  ],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    outDir: mode === 'phone' ? '../dist-phone' : '../dist-web',
    rollupOptions: mode === 'phone' ? { input: resolve('web/phone.html') } : {},
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
}))
