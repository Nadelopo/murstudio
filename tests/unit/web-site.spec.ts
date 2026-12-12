import { describe, expect, it } from 'vitest'
import { X509Certificate } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSecureContext } from 'node:tls'
import { gzipSync } from 'node:zlib'
import { config } from '../../web/server/config'
import { resource, site } from '../../web/server/site'

describe('Изолированная веб-сборка', () => {
  it('пускает только точные имена страниц и файлов', () => {
    expect(resource('/')).toBe('index.html')
    expect(resource('/obs')).toBe('index.html')
    expect(resource('/phone')).toBe('index.html')
    expect(resource('/assets/tracker.worker.js')).toBeNull()
    expect(resource('/assets/tracker.worker-DufwrBPS.js')).toBe('assets/tracker.worker-DufwrBPS.js')
    expect(resource('/assets/worker-vV1_g.js')).toBe('assets/worker-vV1_g.js')
    expect(resource('/models/face_landmarker.task')).toBe('models/face_landmarker.task')
    for (const url of ['/_engine', '/_mur/session', '/_mur/view', '/@vite/client', '/src/main.ts',
      '/assets/../index.html', '/assets/data.json', '/assets/x.js.map', '/assets/%2fapp.js', '/assets/face-abcde.wasm.gz',
      '/.murstudio/scenes.json', '/obs?key=secret', '/phone#secret', '/phone/']) {
      expect(resource(url)).toBeNull()
    }
  })

  it('выбирает для HEAD вариант WASM по Accept-Encoding и наличию сжатого файла', () => {
    const root = mkdtempSync(join(tmpdir(), 'mur-wasm-'))
    const assets = join(root, 'assets')
    const path = join(assets, 'face-abcde.wasm')
    const raw = Buffer.alloc(512)
    const gzip = gzipSync(raw)
    const serve = site(new URL('https://localhost'), root)

    function head(encoding?: string) {
      const req = new IncomingMessage(new Socket())
      req.method = 'HEAD'
      req.url = '/assets/face-abcde.wasm'
      req.headers = { host: 'localhost', 'accept-encoding': encoding }
      const res = new ServerResponse(req)
      serve(req, res)

      return res
    }

    mkdirSync(assets)
    writeFileSync(path, raw)
    try {
      expect(head('gzip').getHeader('Content-Length')).toBe(raw.length)
      expect(head('gzip, identity;q=0').statusCode).toBe(406)

      writeFileSync(path + '.gz', gzip)
      try {
        for (const encoding of [undefined, 'br', 'gzip;q=0, *', 'gzip;q=0.5, identity']) {
          expect(head(encoding).getHeaders()).toMatchObject({
            vary: 'Accept-Encoding',
            'content-type': 'application/wasm',
            'content-length': raw.length,
          })
          expect(head(encoding).hasHeader('Content-Encoding')).toBe(false)
        }

        for (const encoding of ['br, GZip; q=0.5', '*', '*;q=0, gzip']) {
          expect(head(encoding).getHeaders()).toMatchObject({
            vary: 'Accept-Encoding',
            'content-encoding': 'gzip',
            'content-type': 'application/wasm',
            'content-length': gzip.length,
          })
        }
      } finally {
        unlinkSync(path + '.gz')
      }
    } finally {
      unlinkSync(path)
      rmdirSync(assets)
      rmdirSync(root)
    }
  })

  it('использует временный сертификат только для loopback', () => {
    const { host, origin, port, tls, temporary } = config({})
    expect(host).toBe('127.0.0.1')
    expect(port).toBe(4443)
    expect(origin.origin).toBe('https://localhost:4443')
    expect(temporary).toBe(true)
    expect(new X509Certificate(tls.cert).checkHost('localhost')).toBe('localhost')
    expect(() => config({ MUR_WEB_HOST: '0.0.0.0' })).toThrow()
    expect(() => config({ MUR_WEB_ORIGIN: 'https://example.org' })).toThrow()
    expect(() => config({ MUR_TLS_KEY: 'key' })).toThrow()
  })

  it('читает указанную пару TLS и не принимает её для чужого имени', () => {
    const { tls } = config({})
    const directory = mkdtempSync(join(tmpdir(), 'mur-tls-'))
    const cert = join(directory, 'leaf.pem')
    const key = join(directory, 'private.pem')
    try {
      writeFileSync(cert, tls.cert, { mode: 0o600 })
      writeFileSync(key, tls.key, { mode: 0o600 })
      const options = { MUR_TLS_CERT: cert, MUR_TLS_KEY: key }
      const supplied = config({ ...options, MUR_WEB_ORIGIN: 'https://localhost:4445' })
      expect(supplied.temporary).toBe(false)
      expect(supplied.port).toBe(4445)
      expect(() => createSecureContext(supplied.tls)).not.toThrow()
      expect(() => config({ ...options, MUR_WEB_ORIGIN: 'https://example.org' })).toThrow(/сертификате TLS/)
    } finally {
      for (const file of [cert, key]) {
        try {
          unlinkSync(file)
        } catch (reason) {
          if ((reason as NodeJS.ErrnoException).code !== 'ENOENT') throw reason
        }
      }
      rmdirSync(directory)
    }
  })

  it.each(['http://localhost:4443', 'https://example.org/', 'https://user@localhost',
    'https://example.org/obs', 'https://localhost:0', 'https://localhost?q=1', 'https://localhost#abc'])(
    'отвергает адрес %s', MUR_WEB_ORIGIN => {
      expect(() => config({ MUR_WEB_ORIGIN })).toThrow()
    })
})
