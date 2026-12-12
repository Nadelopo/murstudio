import { createServer } from 'node:https'
import { fileURLToPath } from 'node:url'
import { config } from './config'
import { Scenes } from './scenes'
import { site } from './site'
import { attach, tickScenes } from './transport'

function listen() {
  const { host, port, origin, state, temporary, tls } = config(process.env)
  const folder = fileURLToPath(new URL('../dist-web/', import.meta.url))
  const scenes = new Scenes(state, () => performance.now())
  const server = createServer({
    ...tls,
    minVersion: 'TLSv1.2',
    requestTimeout: 15000,
    headersTimeout: 10000,
    handshakeTimeout: 10000,
  }, site(origin, folder))
  server.maxConnections = 512
  const detach = attach(server, origin, scenes)
  const stopTick = tickScenes(scenes)
  server.on('error', () => {
    console.error('Не удалось запустить HTTPS. Проверьте адрес и порт.')
    process.exitCode = 1
    shutdown()
  })
  server.listen(port, host, () => {
    console.info('Мурстудия · Телефон → OBS   ' + origin.origin + '/')
    if (temporary) {
      console.info('Стенд работает только на этом компьютере с временным сертификатом.')
      console.info('Для смартфона укажите домен и доверенную пару MUR_TLS_CERT и MUR_TLS_KEY.')
    }
  })
  function shutdown() {
    stopTick()
    detach()
    server.close()
    server.closeAllConnections()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

try {
  listen()
} catch {
  console.error('Проверьте MUR_WEB_ORIGIN, IP, TLS, OpenSSL и файл сцен. См. инструкцию в README.')
  process.exitCode = 1
}
