import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Packet, Report } from '../src/obs/protocol'
import type { Scenes } from '../web/server/scenes'
import type { ArtNotice } from '../src/art/model'

export type Subscriber = {
  scope: string
  token: string
  role: 'owner' | 'viewer'
}

function send(connection: ServerResponse, name: string, value: unknown) {
  if (!connection.destroyed && !connection.writableEnded) {
    connection.write('event: ' + name + '\ndata: ' + JSON.stringify(value) + '\n\n')
  }
}

// Пустая область относится только к старому локальному источнику /obs.
// Клиент с отозванным допуском никогда не переходит в неё автоматически.
export function createStreams(scenes: Scenes, changed: (scope: string) => void) {
  const streams = new Map<ServerResponse, Subscriber>()

  function valid(client: Subscriber) {
    return !client.token || scenes.authorize(client.token, client.role) === client.scope
  }

  function members(scope: string) {
    return Array.from(streams).filter(([, client]) => client.scope === scope && valid(client))
  }

  function remove(response: ServerResponse) {
    const client = streams.get(response)
    if (!client) return

    streams.delete(response)
    changed(client.scope)
  }

  const heartbeat = setInterval(() => {
    for (const stream of streams.keys()) {
      if (!stream.writableNeedDrain) {
        stream.write(': ping\n\n')
      }
    }
  }, 10000)
  heartbeat.unref()

  return {
    identify(request: IncomingMessage, role: Subscriber['role']): Subscriber | undefined {
      const token = request.headers['x-murstudio-access']
      if (token === undefined) {
        return { role, scope: '', token: '' }
      }
      if (typeof token !== 'string' || !token) return

      const scope = scenes.authorize(token, role)
      if (scope) {
        return { scope, token, role }
      }
    },
    valid,
    has(client: Subscriber) {
      return members(client.scope).some(([, other]) => client.role === other.role && client.token === other.token)
    },
    watching(scope: string) {
      return members(scope).length > 0
    },
    add(response: ServerResponse, client: Subscriber, art?: ArtNotice) {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      response.write('retry: 1000\n\n')
      streams.set(response, client)
      response.on('close', () => remove(response))
      if (client.scope && art) {
        sendArt(response, client, art)
      }
      changed(client.scope)
    },
    wardrobe(scope: string, art: ArtNotice) {
      if (!scope) return

      for (const [response, client] of members(scope)) {
        sendArt(response, client, art)
      }
    },
    invalidate(token: string) {
      for (const [stream, client] of streams) {
        if (client.token !== token) continue

        remove(stream)
        send(stream, 'clear', null)
        stream.end()
      }
    },
    report(scope: string, status: Omit<Report, 'viewers'>) {
      const current = members(scope)
      const viewers = current.filter(([, client]) => client.role === 'viewer').length
      for (const [response, client] of current) {
        if (client.role === 'owner') {
          send(response, 'status', { ...status, viewers })
        }
      }
    },
    clear(scope: string) {
      for (const [response] of members(scope)) {
        send(response, 'clear', null)
      }
    },
    deliver(scope: string, packet: Packet) {
      // Не буферизуем медиаданные для медленных или заново подключившихся клиентов.
      for (const [response, client] of members(scope)) {
        if (response.writableNeedDrain) continue

        if (client.role === 'owner') {
          send(response, 'packet', packet)
        } else {
          send(response, 'frame', packet.frame)
        }
      }
    },
    close() {
      clearInterval(heartbeat)
      for (const stream of streams.keys()) {
        send(stream, 'clear', null)
        stream.end()
      }
      streams.clear()
    },
  }
}

function sendArt(response: ServerResponse, client: Subscriber, art: ArtNotice) {
  const data = client.role === 'owner' || art.active ? art : { ...art, character: null }
  if (response.writableLength > 9 * 1024 * 1024) {
    // Медленный клиент при переподключении получит только актуальную ревизию.
    response.destroy()
    return
  }
  send(response, 'wardrobe', data)
}
