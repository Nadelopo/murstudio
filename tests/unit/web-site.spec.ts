import { describe, expect, it } from 'vitest'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSecureContext } from 'node:tls'
import { config } from '../../web/server/config'
import { resource } from '../../web/server/site'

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
      '/assets/../index.html', '/assets/data.json', '/assets/x.js.map', '/assets/%2fapp.js',
      '/.murstudio/scenes.json', '/obs?key=secret', '/phone#secret', '/phone/']) {
      expect(resource(url)).toBeNull()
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
