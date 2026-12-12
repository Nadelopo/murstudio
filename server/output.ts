import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin, PreviewServer } from 'vite'
import type { Command, OutputConfig, Packet, Report } from '../src/obs/protocol'
import { background, type Background } from './background'
import { localRequest, pairing, readCommand } from './policy'

async function read(request: IncomingMessage) {
  let raw = ''
  request.setEncoding('utf8')
  for await (const chunk of request) {
    raw += chunk
    if (raw.length > 16384) throw new Error('Слишком большой запрос.')
  }

  return readCommand(JSON.parse(raw))
}

function send(connection: ServerResponse, name: string, value: unknown) {
  if (!connection.destroyed) connection.write('event: ' + name + '\ndata: ' + JSON.stringify(value) + '\n\n')
}

function attach(server: PreviewServer) {
  const test = process.env.MUR_E2E === '1'
  const pin = pairing(test, code => {
    if (!test) console.log('\n  Мурстудия · код для передачи устройства в фон OBS     ' + code + '\n')
  })
  const hardware = server.httpServer
  const views = new Set<ServerResponse>()
  const panels = new Set<ServerResponse>()
  let session: Background | null = null
  let closing: Promise<void> | null = null
  let config: OutputConfig | null = null
  let busy = false
  let changing = false
  let error = ''
  let unattended: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let revision = 0

  function report() {
    const status: Report = { viewers: views.size, busy, config, error }
    for (const panel of panels) send(panel, 'status', status)
  }

  function clear() {
    for (const connection of [...views, ...panels]) send(connection, 'clear', null)
  }

  function watchSubscribers() {
    clearTimeout(unattended)
    if (!session || views.size || panels.size) return

    // Небольшой запас на обновление страницы или смену сцены OBS.
    unattended = setTimeout(() => {
      if (!views.size && !panels.size) stop()
    }, test ? 1250 : 5000)
  }

  async function stop(reason = '') {
    if (closing) return closing

    revision++
    clearTimeout(unattended)
    clearTimeout(deadline)
    const previous = session
    session = null
    config = null
    error = reason
    busy = false
    changing = false
    clear()
    closing = previous?.close() ?? Promise.resolve()
    await closing
    closing = null
    report()
    if (previous && !test) console.log('  OBS · фоновый процесс остановлен.')
  }

  function deliver(packet: Packet) {
    if (!config || busy || changing || config.mode !== packet.frame.mode ||
      config.settings.character !== packet.frame.character) return

    if (Date.now() - packet.frame.captured >= 300) return
    if (packet.frame.mode !== 'cutout' && (packet.frame.masked || packet.frame.mask)) return

    // Нет списка снимков или повтора последней картинки при подключении.
    // Медленный клиент пропускает кадры. Его собственный таймер удалит старые маски.
    for (const view of views) {
      if (!view.writableNeedDrain) send(view, 'frame', packet.frame)
    }
    for (const panel of panels) {
      if (!panel.writableNeedDrain) send(panel, 'packet', packet)
    }
  }

  async function command(cmd: Command, port: number) {
    if (cmd.action === 'stop') {
      await stop()
      return
    }

    if (cmd.action === 'start') {
      if (closing) await closing
      if (session || busy) throw new Error('Вывод уже запущен или запускается.')
      if (!panels.size) throw new Error('Нет подключения к панели управления.')
      if (cmd.options.source !== 'demo' && !pin.accept(cmd.code)) {
        throw new Error('Проверьте код в окне pnpm start. Используйте последний напечатанный код.')
      }

      const run = ++revision
      const current = background(port, test, packet => {
        if (run === revision) deliver(packet)
      }, message => {
        if (run === revision) stop(message)
      })
      session = current
      busy = true
      error = ''
      report()
      deadline = setTimeout(() => {
        if (run === revision) stop('Истекло время запуска. Проверьте устройство и повторите попытку.')
      }, 35000)
      try {
        await current.start(cmd.options)
        if (run !== revision) throw new Error('Запуск отменён.')

        const { source, mode, label, settings } = cmd.options
        config = { source, mode, label, settings }
        busy = false
        clearTimeout(deadline)
        report()
        watchSubscribers()
        if (!test) console.log('  OBS · активен фон (' + source + '). Для остановки откройте панель или нажмите Ctrl+C.')
      } catch (reason) {
        const message = reason instanceof Error && !/playwright|page\.|browser\.|context\.|\n/i.test(reason.message)
          ? reason.message : 'Не удалось запустить фоновый вход. Проверьте Chrome или Edge и выбранное устройство.'
        if (run === revision) await stop(message)
        throw new Error(message)
      }
      return
    }

    if (!session || !config || busy) throw new Error('Вывод не активен.')
    if (changing) throw new Error('Предыдущая команда ещё выполняется.')
    if (cmd.action === 'change') {
      if (config.source !== 'demo' && (config.source === 'microphone') !== (cmd.mode === 'voice')) {
        throw new Error('Для смены типа устройства остановите вывод.')
      }
      cmd.settings.devices = config.settings.devices
      if (config.mode !== cmd.mode) clear()
    }

    const run = revision
    changing = true
    try {
      await session.update(cmd)
      if (run === revision && cmd.action === 'change') {
        config = { ...config, mode: cmd.mode, settings: cmd.settings }
        report()
      }
    } catch {
      if (run === revision) await stop('Не удалось изменить параметры фонового вывода.')
      throw new Error('Вывод прерван.')
    } finally {
      if (run === revision) changing = false
    }
  }

  hardware.once('listening', pin.rotate)
  hardware.once('close', () => stop())
  const heartbeat = setInterval(() => {
    for (const destination of [...views, ...panels]) {
      if (!destination.writableNeedDrain) destination.write(': ping\n\n')
    }
  }, 10000)
  heartbeat.unref()
  hardware.once('close', () => clearInterval(heartbeat))

  server.middlewares.use((request, response, next) => {
    const path = request.url ?? ''
    if (!path.startsWith('/_mur/')) return next()

    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    if (test) response.setHeader('X-Murstudio-Inputs', 'synthetic')
    if (!localRequest(request, path)) {
      response.writeHead(403)
      return response.end()
    }

    if (path === '/_mur/command') {
      response.setHeader('Content-Type', 'application/json')
      read(request).then(cmd => command(cmd, request.socket.localPort!)).then(() => {
        response.end('{}')
      }).catch(reason => {
        response.statusCode = 400
        const message = reason instanceof Error && !(reason instanceof SyntaxError) && !(reason instanceof TypeError)
          ? reason.message : 'Неверная команда.'
        response.end(JSON.stringify({ error: message }))
      })
      return
    }

    const subscribers = path === '/_mur/view' ? views : panels
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.write('retry: 1000\n\n')
    subscribers.add(response)
    response.on('close', () => {
      subscribers.delete(response)
      watchSubscribers()
      report()
    })
    watchSubscribers()
    report()
  })
}

export function outputPlugin(): Plugin {
  return {
    name: 'murstudio-local-output',
    configurePreviewServer(server) {
      attach(server)
    },
  }
}
