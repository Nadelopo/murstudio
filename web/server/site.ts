import { createReadStream, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join } from 'node:path'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
}

export function resource(url: string) {
  if (url === '/' || url === '/phone' || url === '/obs') return 'index.html'
  if (url === '/models/face_landmarker.task' || url === '/mark.svg') return url.slice(1)
  if (/^\/assets\/[\w-]+(?:\.[\w-]+)*-[\w-]{5,}\.(?:png|svg|js|css|wasm|woff2)$/.test(url)) return url.slice(1)
  return null
}

export function site(origin: URL, folder: string) {
  const security = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self' wss://" + origin.host,
    "worker-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')

  return (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? ''
    const camera = url === '/phone' ? '(self)' : '()'
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Permissions-Policy', 'camera=' + camera + ', microphone=(), display-capture=()')
    res.setHeader('Content-Security-Policy', security)
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    if (req.headers.host !== origin.host || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(403).end()
      return
    }

    const file = resource(url)
    if (!file) {
      res.writeHead(404).end()
      return
    }

    const path = join(folder, file)
    try {
      const info = statSync(path)
      if (!info.isFile()) throw new Error()

      res.setHeader('Content-Type', types[extname(path)])
      res.setHeader('Content-Length', info.size)
      if (file.startsWith('assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      if (req.method === 'HEAD') {
        res.end()
        return
      }

      const stream = createReadStream(path)
      stream.on('error', () => res.destroy())
      res.on('close', () => stream.destroy())
      stream.pipe(res)
    } catch {
      res.writeHead(404).end()
    }
  }
}
