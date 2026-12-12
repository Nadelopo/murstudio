// Node 24. Локальная студия использует тестовые ключи и базу в памяти.
// По умолчанию нужен путь к собранным исходникам сайта. --hosted проверяет настоящий сайт.
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:https'
import { join, resolve, extname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { config } from '../../web/server/config.ts'

const option = process.argv[2]
const hosted = option === '--hosted'
const port = '4775'
const studio = 'http://localhost:' + port
const site = hosted ? 'https://murstudio.firexvue.chatgpt.site' : 'https://localhost:4776'
let server
let pc
let db

async function preview(folder) {
  const latency = Number(process.env.MUR_TEST_SIGNAL_RTT || 0) / 2
  const { default: worker } = await import(pathToFileURL(resolve(folder, 'dist/server/index.js')).href)
  db = new DatabaseSync(':memory:')
  const dir = join(folder, 'drizzle')
  for (const sql of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(dir, sql), 'utf8'))
  }
  const DB = { prepare(sql) {
    const statement = db.prepare(sql)
    return { bind(...args) {
      return {
        async first() { return statement.get(...args) ?? null },
        async run() { return { meta: statement.run(...args) } },
      }
    } }
  } }
  const types = { '.js': 'application/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
    '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' }
  const ASSETS = { fetch(request) {
    const name = new URL(request.url).pathname
    if (!/^\/(?:assets\/|models\/)?[\w.-]+$/.test(name)) {
      return new Response(null, { status: 404 })
    }
    return new Response(readFileSync(join(folder, 'dist/client', name)), {
      headers: { 'Content-Type': types[extname(name)] ?? 'application/octet-stream' },
    })
  } }
  const { tls } = config({})
  server = createServer(tls, async (req, res) => {
    try {
      const data = []
      for await (const chunk of req) data.push(chunk)
      const delayed = latency > 0 && req.url === '/local-signal'
      if (delayed) await wait(latency)
      const reply = await worker.fetch(new Request(site + req.url, {
        method: req.method, headers: req.headers, body: data.length ? Buffer.concat(data) : undefined,
      }), { DB, ASSETS })
      if (delayed) await wait(latency)
      if (process.env.MUR_TRACE === '1' && req.url === '/local-signal') {
        const sent = JSON.parse(Buffer.concat(data).toString())
        const result = await reply.clone().json()
        const describe = part => part.messages?.map(m => m.type + (m.code ? '/' + m.code : '')).join(',')
        if (describe(sent) || describe(result) || result.closed) {
          console.log(sent.host ? 'PC' : 'Mobile', describe(sent), '->', result.state, describe(result))
        }
      }
      res.writeHead(reply.status, Object.fromEntries(reply.headers))
      res.end(Buffer.from(await reply.arrayBuffer()))
    } catch {
      res.writeHead(500).end()
    }
  })
  server.listen(4776, '127.0.0.1')
  await once(server, 'listening')
}

try {
  if (!hosted) await preview(option)
  pc = fork('dist-studio/main.js', [], {
    env: { ...process.env, MUR_E2E: '1', MUR_STUDIO_PORT: port, MUR_TEST_PHONE_SITE: site },
    silent: true,
  })
  await new Promise((resolve, reject) => {
    pc.once('exit', () => reject(new Error('Изолированная студия не запустилась')))
    pc.stdout.on('data', chunk => {
      if (chunk.toString().includes(studio)) resolve()
    })
  })
  const test = fork('tests/sites/local-phone.mjs', [studio, site, ...(hosted ? ['--hosted'] : [])])
  const [code] = await once(test, 'exit')
  process.exitCode = code ?? 1
} finally {
  if (pc?.connected) {
    pc.disconnect()
    await once(pc, 'exit')
  }
  server?.close()
  server?.closeAllConnections()
  db?.close()
}
