import { createServer, type RequestListener, type Server } from 'node:http'
import { createServer as createTlsServer, type Server as TlsServer } from 'node:https'
import type { Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import { Scenes } from '../web/server/scenes'
import { site, validAddress } from '../web/server/site'
import { attach, tickScenes } from '../web/server/transport'
import { hostedPhones } from './hostedPhone'
import { phoneSite, siteConnection } from './phoneBrowser'
import { createOutput } from './output'
import { phoneConfig, type PhoneInfo } from './phone'

function listen(server: Server | TlsServer, port: number, host: string) {
  server.maxConnections = 512
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

function track(server: Server | TlsServer) {
  const connections = new Set<Socket>()
  server.on('connection', (socket: Socket) => {
    connections.add(socket)
    socket.once('close', () => connections.delete(socket))
  })

  return () => {
    server.close()
    // Учитываем также подключения, не завершившие TLS или upgrade.
    for (const socket of connections) {
      socket.destroy()
    }
  }
}

async function start() {
  const test = process.env.MUR_E2E === '1'
  const command = process.argv[2] === '--host' ? 'pnpm dev --host' : 'pnpm start'
  const useSite = command === 'pnpm dev --host' || !process.env.MUR_WEB_ORIGIN
  const remote = test ? process.env.MUR_TEST_PHONE_SITE : useSite ? phoneSite : undefined
  const connection = remote ? siteConnection(remote) : undefined
  const port = test ? Number(process.env.MUR_STUDIO_PORT || 4713) : 4173
  const origin = new URL('http://localhost:' + port)
  const scenes = new Scenes(test ? undefined : '.murstudio/studio.json', () => performance.now(), true)
  const phone: PhoneInfo = { origin: '', error: '' }
  const limits = { requestTimeout: 15000, headersTimeout: 10000 }
  const studio = site(origin, fileURLToPath(new URL('../dist/', import.meta.url)), 'studio')
  let ready = false
  const handle: RequestListener = (request, response) => {
    if (!ready) {
      response.writeHead(503).end()
      return
    }
    if (!validAddress(request, origin, 'studio') ||
        (request.url === '/_engine' && !output.engineAllowed(request))) {
      response.writeHead(403).end()
      return
    }
    if (output.handle(request, response)) return

    studio(request, response)
  }
  // localhost может разрешиться в любую из двух loopback-семей.
  // Не оставляем браузеру возможность выбрать другой процесс на том же порту.
  const local = createServer(limits, handle)
  const local6 = createServer(limits, handle)
  const output = createOutput(local, scenes, phone)
  const closeLocal = track(local)
  const closeLocal6 = track(local6)
  const detachLocal = attach([local, local6], origin, scenes, 'studio')
  const stopTick = tickScenes(scenes)
  let closePhone: (() => void | Promise<void>) | undefined
  let stopping = false

  async function shutdown() {
    if (stopping) return

    stopping = true
    process.off('disconnect', shutdown)
    ready = false
    stopTick()
    detachLocal()
    const closing = closePhone?.()
    closeLocal6()
    closeLocal()
    const stopOutput = output.close()
    if (connection) {
      // Даём сайту отозвать приглашения, но не ждём сеть при обрыве связи.
      await Promise.race([closing, new Promise(resolve => setTimeout(resolve, 2000).unref())])
      await connection.close()
    }
    await stopOutput
  }

  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('disconnect', shutdown)

  try {
    try {
      await listen(local6, port, '::1')
    } catch (reason) {
      const code = (reason as NodeJS.ErrnoException).code
      if (code !== 'EAFNOSUPPORT' && code !== 'EADDRNOTAVAIL') {
        throw reason
      }
    }
    if (stopping) return

    await listen(local, port, '127.0.0.1')
  } catch (reason) {
    console.error((reason as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? `Порт ${port} занят. Остановите другой процесс и повторите ${command}. Адрес OBS не изменён.`
      : `Не удалось открыть localhost:${port}. Проверьте доступность порта.`)
    process.exitCode = 1
    await shutdown()
    return
  }
  if (stopping) return

  if (remote && connection) {
    phone.origin = remote
    phone.hosted = connection.check
    closePhone = scenes.usePhoneLink(hostedPhones(scenes, connection.post))
  } else try {
    const config = phoneConfig(process.env)
    if (test) {
      phone.testCA = config.tls.cert
    }
    const folder = fileURLToPath(new URL('../dist-phone/', import.meta.url))
    const mobile = createTlsServer({
      ...limits, ...config.tls, minVersion: 'TLSv1.2', handshakeTimeout: 10000,
    }, site(config.origin, folder, 'phone'))
    const close = track(mobile)
    const detach = attach(mobile, config.origin, scenes, 'phone')
    closePhone = () => {
      detach()
      close()
      closePhone = undefined
      phone.origin = ''
    }
    await listen(mobile, config.port, config.host)
    if (stopping) return

    phone.origin = config.origin.origin
    mobile.on('error', () => {
      closePhone?.()
      phone.error = `Вход телефона остановлен. Проверьте адрес и порт HTTPS, перезапустите ${command}.`
      console.warn(phone.error)
    })
  } catch (reason) {
    closePhone?.()
    const error = reason as NodeJS.ErrnoException
    if (error.code === 'EADDRINUSE') {
      phone.error = 'Порт HTTPS уже занят. Освободите его или измените порт в MUR_WEB_ORIGIN и перезапустите pnpm start.'
    } else if (error.code) {
      phone.error = `Проверьте IP компьютера, порт HTTPS и соответствие ключа сертификату. Перезапустите ${command}.`
    } else {
      phone.error = error.message
    }
  }
  if (stopping) return

  ready = true
  console.info('Мурстудия · Local  ' + origin.origin + '/')
  console.info('Телефон · ' + (remote ? 'Откройте в студии «Телефон → Подключить по QR»' :
    phone.origin ? phone.origin + '/phone' : phone.error))
}

start().catch(() => {
  console.error('Ошибка запуска. Проверьте файл .murstudio/studio.json и параметры сервера.')
  process.exitCode = 1
})
