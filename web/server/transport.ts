import type { Server } from 'node:https'
import { WebSocket, WebSocketServer } from 'ws'
import type { Client, Scenes } from './scenes'
import { Attempts } from './limits'
import { parseRequest } from './request'

export function attach(server: Server, origin: URL, scenes: Scenes) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 24 * 1024, perMessageDeflate: false })
  const attempts = new Attempts()
  const creations = new Attempts(20)
  const alive = new WeakSet<WebSocket>()
  server.on('upgrade', (req, stream, head) => {
    const ip = req.socket.remoteAddress
    if (!ip || !attempts.admit(ip, performance.now()) || sockets.clients.size >= 256 ||
        req.method !== 'GET' || req.url !== '/signal' || req.headers.host !== origin.host ||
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
        scenes.receive(client, msg)
      })
    })
  })

  const timer = setInterval(() => scenes.tick(), 400)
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
    clearInterval(timer)
    clearInterval(ping)
    for (const socket of sockets.clients) socket.terminate()
    sockets.close()
  }
}
