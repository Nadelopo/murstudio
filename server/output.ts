import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { Command, OutputConfig, Packet } from '../src/obs/protocol'
import type { Scenes } from '../web/server/scenes'
import { background, type Background } from './background'
import { localRequest, pairing, readCommand } from './policy'
import { createStreams, type Subscriber } from './streams'
import { checkPhone, type PhoneInfo } from './phone'
import { createArt, readArt } from './art'

async function read(request: IncomingMessage) {
  let raw = ''
  request.setEncoding('utf8')
  for await (const chunk of request) {
    raw += chunk
    if (raw.length > 16384) {
      throw new Error('Слишком большой запрос.')
    }
  }

  return readCommand(JSON.parse(raw))
}

export function createOutput(server: Server, scenes: Scenes, phoneInfo: PhoneInfo) {
  const test = process.env.MUR_E2E === '1'
  const art = createArt(test)
  const pin = pairing(test, code => {
    if (!test) {
      console.log('\n  Мурстудия · код для передачи устройства в фон OBS     ' + code + '\n')
    }
  })
  const streams = createStreams(scenes, scope => {
    watchSubscribers(scope)
    report(scope)
  })
  const revisions = new Map<string, string>()
  let session: Background | null = null
  let closing: Promise<void> | null = null
  let config: OutputConfig | null = null
  let owner = ''
  let engineKey = ''
  let changing = false
  let artRevision = 0
  let closed = false
  let unattended: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let updates = Promise.resolve()

  function revision(scope: string) {
    if (!revisions.has(scope)) {
      revisions.set(scope, randomUUID())
    }
    return revisions.get(scope)!
  }

  function report(scope: string, error = '') {
    const active = session && scope === owner
    streams.report(scope, {
      revision: revision(scope),
      config: active ? config : null,
      busy: !!active && !config,
      error,
    })
  }

  function watchSubscribers(scope: string) {
    if (!session || scope !== owner) return

    clearTimeout(unattended)
    if (streams.watching(scope)) return

    unattended = setTimeout(() => {
      if (scope === owner && !streams.watching(scope)) {
        stop()
      }
    }, test ? 1250 : 5000)
  }

  async function stop(reason = '', detached = false) {
    if (closing) {
      return closing
    }

    const scope = owner
    const previous = session
    const mode = config?.mode ?? scenes.source(scope)?.mode ?? 'voice'
    clearTimeout(unattended)
    clearTimeout(deadline)
    engineKey = ''
    session = null
    config = null
    changing = false
    streams.clear(scope)
    revisions.delete(scope)
    closing = previous?.close() ?? Promise.resolve()
    if (scope && !detached) {
      scenes.select(scope, reason ? 'idle' : 'stopped', mode)
    }

    await closing
    closing = null
    if (!closed && (!scope || scenes.source(scope))) {
      report(scope, reason)
    }
    if (previous && !test) {
      console.log('  OBS · фоновый процесс остановлен.')
    }
  }

  scenes.observe({
    invalidate: streams.invalidate,
    switch(scope, state) {
      streams.clear(scope)
      if (state.source === 'phone' || state.source === 'idle' || state.source === 'stopped') {
        revisions.delete(scope)
        if (session && owner === scope) {
          stop('', true)
        }
        report(scope)
      }
    },
    remove(scope) {
      if (session && scope === owner) {
        stop('', true)
      }
      revisions.delete(scope)
      art.remove(scope)
    },
  })

  function deliver(packet: Packet) {
    const { frame } = packet
    if (!config || changing || (frame.artRevision ?? 0) !== artRevision ||
      config.mode !== frame.mode || config.settings.character !== frame.character ||
      frame.generation !== config.generation || (owner && scenes.source(owner)?.generation !== frame.generation)) return
    if (Date.now() - frame.captured >= 300 || (frame.mode !== 'cutout' && (frame.masked || frame.mask))) return

    streams.deliver(owner, packet)
  }

  async function command(cmd: Command, port: number, expected: string | string[] | undefined, client: Subscriber) {
    const { scope } = client
    // Уже переключённый телефон может вернуться к демо раньше, чем Chrome
    // освободит профиль. Ждём завершения, затем заново сверяем все права.
    if (cmd.action === 'start' && closing) {
      await closing
    }

    if (closed || !streams.valid(client) || expected !== revision(scope)) {
      throw new Error('Показ уже изменился. Проверьте текущий режим.')
    }
    if (cmd.action === 'stop' && scope && scenes.source(scope)?.source === 'phone') {
      scenes.select(scope, 'idle', 'avatar')
      return
    }
    if (session && owner !== scope) {
      throw new Error('Фоновый захват занят другой сценой. Сначала остановите его в её панели.')
    }
    if (cmd.action === 'stop') {
      if (session) {
        await stop()
      }
      return
    }

    if (cmd.action === 'start') {
      if (session || closing) {
        throw new Error('Дождитесь завершения предыдущей команды.')
      }
      if (!streams.has(client)) {
        throw new Error('Нет подключения к панели управления.')
      }
      if (cmd.options.source !== 'demo' && !pin.accept(cmd.code)) {
        throw new Error('Проверьте код в окне pnpm start. Используйте последний напечатанный код.')
      }

      const { source, mode, label, settings } = cmd.options
      settings.character = scenes.character(scope) ?? settings.character
      owner = scope
      revisions.delete(scope)
      cmd.options.generation = scope ? scenes.select(scope, source, mode) : 0
      engineKey = randomUUID()
      const current: Background = background(port, test, engineKey, packet => {
        if (session === current) {
          deliver(packet)
        }
      }, message => {
        if (session === current) {
          stop(message)
        }
      })
      session = current
      report(scope)
      deadline = setTimeout(() => {
        if (session === current) {
          stop('Истекло время запуска. Проверьте устройство и повторите попытку.')
        }
      }, 35000)
      try {
        const appearance = art.get(scope)
        artRevision = appearance.revision
        await current.start(cmd.options, appearance.active ? appearance : { ...appearance, character: null })
        if (session !== current) {
          throw new Error('Запуск отменён.')
        }

        config = { source, mode, label, settings, generation: cmd.options.generation }
        clearTimeout(deadline)
        report(scope)
        watchSubscribers(scope)
        if (!test) {
          console.log('  OBS · активен фон (' + source + '). Для остановки откройте панель или нажмите Ctrl+C.')
        }
      } catch (reason) {
        const message = reason instanceof Error && !/playwright|page\.|browser\.|context\.|\n/i.test(reason.message)
          ? reason.message : 'Не удалось запустить фоновый вход. Проверьте Chrome или Edge и выбранное устройство.'
        if (session === current) {
          await stop(message)
        }
        throw new Error(message)
      }
      return
    }

    if (!session || !config) {
      throw new Error('Вывод не активен.')
    }
    if (cmd.action === 'change') {
      if (config.source !== 'demo' && (config.source === 'microphone') !== (cmd.mode === 'voice')) {
        throw new Error('Для смены типа устройства остановите вывод.')
      }
      cmd.settings.devices = config.settings.devices
      // Прежний снимок ползунков не может отменить подтверждённый выбор героя.
      cmd.settings.character = scenes.character(scope) ?? cmd.settings.character
      cmd.generation = config.generation
      if (config.mode !== cmd.mode) {
        streams.clear(scope)
        cmd.generation = scope ? scenes.select(scope, config.source, cmd.mode) : 0
      }
    }

    const current = session
    changing = true
    try {
      await current.update(cmd)
      if (current === session && cmd.action === 'change') {
        config = { ...config, mode: cmd.mode, settings: cmd.settings, generation: cmd.generation }
        report(scope)
      }
    } catch {
      if (current === session) {
        await stop('Не удалось изменить параметры фонового вывода.')
      }
      throw new Error('Вывод прерван.')
    } finally {
      if (current === session) {
        changing = false
      }
    }
  }

  server.once('listening', pin.rotate)

  async function changeArt(client: Subscriber, body: unknown) {
    const { scope } = client
    if (closed || !scope || !streams.valid(client) || !streams.has(client)) {
      throw new Error('Восстановите доступ к сцене и повторите действие.')
    }

    const current = owner === scope ? session : null
    if (current && !config) {
      throw new Error('Дождитесь запуска вывода.')
    }
    const previous = art.get(scope)
    const next = art.apply(scope, body, id => scenes.setCharacter(scope, id))
    if (!next.preset || next.revision !== previous.revision) {
      streams.clear(scope)
      streams.wardrobe(scope, next)
    }
    if (!current) return

    changing = true
    artRevision = next.revision
    try {
      await current.apply(next.active ? next : { ...next, character: null })
      if (current === session && config && next.preset) {
        config.settings.character = next.preset
        report(scope)
      }
    } catch {
      if (current === session) {
        await stop('Образ сохранён. Повторите запуск фонового вывода.')
      }
    } finally {
      if (current === session) {
        changing = false
      }
    }
  }

  function handle(request: IncomingMessage, response: ServerResponse) {
    const path = request.url ?? ''
    if (!path.startsWith('/_mur/')) {
      return false
    }

    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    if (test) {
      response.setHeader('X-Murstudio-Inputs', 'synthetic')
    }
    const client = streams.identify(request, path === '/_mur/view' ? 'viewer' : 'owner')
    if (closed || !client || !localRequest(request, path) || (path === '/_mur/character' && !client.scope)) {
      response.writeHead(403).end()
      return true
    }

    if (path === '/_mur/phone') {
      response.setHeader('Content-Type', 'application/json')
      checkPhone(phoneInfo, test)
          .then(info => response.end(JSON.stringify({ origin: info.origin, error: info.error, hosted: phoneInfo.hosted ? true : undefined })))
        .catch(() => response.end(JSON.stringify({ origin: '', error: 'Проверьте HTTPS и повторите проверку.' })))
      return true
    }
    if (path === '/_mur/character') {
      response.setHeader('Content-Type', 'application/json')
      readArt(request).then(body => {
        const result = updates.then(() => changeArt(client, body))
        updates = result.catch(() => {})
        return result
      }).then(() => response.end('{}')).catch(reason => {
        response.statusCode = 400
        const error = reason instanceof Error && !(reason instanceof SyntaxError) && !(reason instanceof TypeError)
          ? reason.message : 'Проверьте описание персонажа.'
        response.end(JSON.stringify({ error }))
      })
      return true
    }
    if (path === '/_mur/command') {
      response.setHeader('Content-Type', 'application/json')
      read(request).then(cmd => {
        const apply = () => command(cmd, request.socket.localPort!, request.headers['x-murstudio-revision'], client)
        if (cmd.action === 'stop' || cmd.action === 'start') {
          return apply()
        }

        const result = updates.then(apply)
        updates = result.catch(() => {})
        return result
      }).then(() => {
        response.end('{}')
      }).catch(reason => {
        response.statusCode = 400
        const message = reason instanceof Error && !(reason instanceof SyntaxError) && !(reason instanceof TypeError)
          ? reason.message : 'Неверная команда.'
        response.end(JSON.stringify({ error: message }))
      })
      return true
    }

    streams.add(response, client, client.scope ? art.get(client.scope) : undefined)
    return true
  }

  return {
    handle,
    engineAllowed(request: IncomingMessage) {
      if (!engineKey || request.method !== 'GET' || request.headers['x-murstudio-engine'] !== engineKey) {
        return false
      }
      engineKey = ''
      return true
    },
    async close() {
      closed = true
      streams.close()
      await stop('', true)
    },
  }
}
