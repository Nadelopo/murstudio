import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import type { Client, Scenes } from './scenes'
import { Attempts } from './limits'
import { parseRequest } from './request'
import { validAddress, type Access } from './site'
import type { Request } from '../shared/protocol'

// Один таймер на экземпляр Scenes, независимо от числа входов.
export function tickScenes(scenes: Scenes) {
  const timer = setInterval(() => scenes.tick(), 400)
  return () => clearInterval(timer)
}

// Ограничение касается каждого входа в сцену. Дальнейшие команды Scenes
// проверяет по привязанной к соединению роли, включая смену роли на лету.
export function allows(access: Access, request: Request) {
  if (access === 'web' || (!('key' in request) && request.type !== 'create')) {
    return true
  }

  const phone = ['join', 'resume', 'retire'].includes(request.type)
  return access === 'phone' ? phone : !phone
}

export function attach(servers: Server | Server[], origin: URL, scenes: Scenes, access: Access = 'web') {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 24 * 1024, perMessageDeflate: false })
  const attempts = new Attempts()
  const creations = new Attempts(20)
  const alive = new WeakSet<WebSocket>()
  let closed = false
  function upgrade(req: IncomingMessage, stream: Duplex, head: Buffer) {
    const ip = access === 'studio' ? 'loopback' : req.socket.remoteAddress
    if (closed || !ip || !attempts.admit(ip, performance.now()) || sockets.clients.size >= 256 ||
        req.method !== 'GET' || req.url !== '/signal' || !validAddress(req, origin, access) ||
        req.headers.origin !== origin.origin || req.headers['sec-websocket-protocol']) {
      stream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }

    sockets.handleUpgrade(req, stream, head, socket => {
      const client: Client = {
        send(notice) {
          if (socket.readyState !== WebSocket.OPEN) return
          if (socket.bufferedAmount > 64 * 1024) {
            socket.terminate()
            return
          }
          socket.send(JSON.stringify(notice))
        },
        close: () => socket.close(1000),
      }
      const deadline = setTimeout(() => socket.terminate(), 8000)
      let count = 0
      let start = performance.now()
      alive.add(socket)
      socket.on('pong', () => alive.add(socket))
      socket.on('error', () => socket.terminate())
      socket.on('close', () => {
        clearTimeout(deadline)
        scenes.disconnect(client)
      })
      socket.on('message', (raw, binary) => {
        if (socket.readyState !== WebSocket.OPEN) return
        const now = performance.now()
        if (now - start >= 1000) {
          start = now
          count = 0
        }

        if (binary || ++count > 20 || !Buffer.isBuffer(raw)) {
          socket.close(1008)
          return
        }
        const msg = parseRequest(raw.toString('utf8'))
        if (!msg || (msg.type === 'create' && !creations.admit(ip, now))) {
          client.send({ type: 'error', code: msg ? 'capacity' : 'invalid' })
          socket.close(1008)
          return
        }

        clearTimeout(deadline)
        if (!allows(access, msg)) {
          client.send({ type: 'error', code: 'denied' })
          socket.close(1008)
          return
        }
        scenes.receive(client, msg)
      })
    })
  }

  for (const server of Array.isArray(servers) ? servers : [servers]) {
    server.on('upgrade', upgrade)
  }

  const ping = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!alive.delete(socket)) socket.terminate()
      else if (socket.readyState === WebSocket.OPEN) {
        socket.ping()
        socket.send('{"type":"pulse"}')
      }
    }
    attempts.sweep(performance.now())
    creations.sweep(performance.now())
  }, 4000)
  return () => {
    closed = true
    clearInterval(ping)
    for (const socket of sockets.clients) socket.terminate()
    sockets.close()
  }
}
