import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Проверяем до сборки, иначе второй запуск перезапишет файлы действующей студии.
function checkPort(host) {
  return new Promise((resolve, reject) => {
    const probe = createServer(socket => socket.destroy())
    probe.once('error', error => {
      if (host === '::1' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) {
        resolve()
      } else {
        reject(error)
      }
    })
    probe.listen(4173, host, () => probe.close(resolve))
  })
}

// --host запускает полную студию с телефоном. Vite остаётся на localhost.
const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--host') {
  try {
    await checkPort('127.0.0.1')
    await checkPort('::1')
  } catch {
    console.error('Порт 4173 недоступен. Остановите предыдущую студию перед запуском pnpm dev --host.')
    process.exit(1)
  }

  const build = spawnSync(process.execPath, [process.env.npm_execpath, 'build'], { stdio: 'inherit' })
  if (build.status !== 0) {
    process.exit(build.status ?? 1)
  }

  await import('../dist-studio/main.js')
} else if (args.some(arg => arg === '--host' || arg.startsWith('--host='))) {
  console.error('Для телефона используйте pnpm dev --host без IP. Локальная панель остаётся на ПК.')
  process.exitCode = 1
} else {
  const vite = dirname(createRequire(import.meta.url).resolve('vite/package.json'))
  process.argv.splice(2, 0, '--host', 'localhost')
  await import(pathToFileURL(join(vite, 'bin/vite.js')).href)
}
