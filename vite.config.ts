import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { outputPlugin } from './server/output'

const headers = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "connect-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; '),
  'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=()',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

export default defineConfig({
  plugins: [vue(), outputPlugin()],
  server: {
    host: 'localhost', headers,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem,key,pfx}', '**/.git/**', '**/.murstudio/**'] },
  },
  preview: { host: 'localhost', headers, cors: false },
  worker: { format: 'es' },
  build: { target: 'es2022', assetsInlineLimit: 0 },
})
