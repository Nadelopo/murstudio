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

export type Access = 'web' | 'studio' | 'phone'

export function validAddress(req: IncomingMessage, origin: URL, access: Access) {
  const { host, origin: from } = req.headers
  if (host !== origin.host || (from !== undefined && from !== origin.origin)) {
    return false
  }

  return access !== 'studio' || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
}

export function resource(url: string, access: Access = 'web') {
  if (access === 'phone' && url === '/phone') {
    return 'phone.html'
  }
  if (access === 'studio' && ['/', '/index.html', '/obs', '/obs/', '/_engine'].includes(url)) {
    return 'index.html'
  }
  if (access === 'web' && ['/', '/phone', '/obs'].includes(url)) {
    return 'index.html'
  }
  if (url === '/models/face_landmarker.task' || url === '/mark.svg') return url.slice(1)
  if (/^\/assets\/[\w-]+(?:\.[\w-]+)*-[\w-]{5,}\.(?:png|svg|js|css|wasm|woff2)$/.test(url)) return url.slice(1)
  return null
}

function wasmEncoding(header = '') {
  const weights = new Map<string, number>()
  for (const item of header.toLowerCase().split(',')) {
    const match = /^\s*(gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(item)
    if (match) {
      weights.set(match[1], Number(match[2] ?? 1))
    }
  }

  const gzip = weights.get('gzip') ?? weights.get('*') ?? 0
  const identity = weights.get('identity')

  return {
    preferGzip: gzip > 0 && gzip >= (identity ?? 0),
    allowIdentity: (identity ?? weights.get('*')) !== 0,
  }
}

export function site(origin: URL, folder: string, access: Access = 'web') {
  const local = access === 'studio'
  const security = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self' " + (local ? 'ws://' : 'wss://') + origin.host,
    "worker-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')

  return (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? ''
    const studioInput = local && ['/', '/index.html', '/_engine'].includes(url)
    const camera = studioInput || (!local && url === '/phone') ? '(self)' : '()'
    const microphone = studioInput ? '(self)' : '()'
    res.setHeader('Referrer-Policy', local ? 'same-origin' : 'no-referrer')
    res.setHeader('Permissions-Policy', `camera=${camera}, microphone=${microphone}, display-capture=()`)
    res.setHeader('Content-Security-Policy', security)
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    if (!validAddress(req, origin, access) || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(403).end()
      return
    }

    const file = resource(url, access)
    if (!file) {
      res.writeHead(404).end()
      return
    }

    const path = join(folder, file)
    try {
      let info = statSync(path)
      if (!info.isFile()) throw new Error()

      let source = path
      if (file.endsWith('.wasm')) {
        res.setHeader('Vary', 'Accept-Encoding')
        const { preferGzip, allowIdentity } = wasmEncoding(req.headers['accept-encoding'])
        const compressed = preferGzip && statSync(path + '.gz', { throwIfNoEntry: false })
        if (compressed && compressed.isFile()) {
          source += '.gz'
          info = compressed
          res.setHeader('Content-Encoding', 'gzip')
        } else if (!allowIdentity) {
          res.writeHead(406).end()
          return
        }
      }

      res.setHeader('Content-Type', types[extname(path)])
      if (access === 'phone' && url === '/phone') {
        res.setHeader('X-Murstudio-Page', 'phone')
      }
      res.setHeader('Content-Length', info.size)
      if (file.startsWith('assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      if (req.method === 'HEAD') {
        res.end()
        return
      }

      const stream = createReadStream(source)
      stream.on('error', () => res.destroy())
      res.on('close', () => stream.destroy())
      stream.pipe(res)
    } catch {
      res.writeHead(404).end()
    }
  }
}
