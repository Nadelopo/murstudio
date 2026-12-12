import { afterEach, expect, it, vi } from 'vitest'
import { connect } from '../../web/client/socket'
import { leaseMs, pingMs, type Notice, type Request } from '../../web/shared/protocol'

const key = 'x'.repeat(43)
const scene = 'A'.repeat(22)
const enable = { type: 'previewEnable' } as const
const source = { type: 'source', source: 'phone', mode: 'avatar', generation: 1 } as const

function open() {
  vi.useFakeTimers()
  vi.stubGlobal('location', { host: 'localhost', protocol: 'https:' })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, setInterval }))
  const sent: Request[] = []
  let wire!: WebSocket
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1
    readyState = 1
    bufferedAmount = 0
    constructor() {
      wire = this as unknown as WebSocket
    }

    send(message: string) {
      sent.push(JSON.parse(message))
    }

    close() {
      this.readyState = 3
    }
  })

  const confirmed = vi.fn()
  const lost = vi.fn()
  const notice = vi.fn()
  const socket = connect({ type: 'join', scene, key }, notice, lost, confirmed)
  wire.onopen!(new Event('open'))
  function receive(message: Notice) {
    wire.onmessage!(new MessageEvent('message', { data: JSON.stringify(message) }))
  }

  receive({ type: 'approved', recovery: key })
  socket.send(enable)
  return { sent, receive, socket, confirmed, notice, lost }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('не отправляет команды превью серверу без режима локальной студии', () => {
  const { sent, receive, socket, confirmed } = open()
  receive({ type: 'pair', session: null, character: 'cat' })
  receive({ type: 'pulse' })
  vi.advanceTimersByTime(leaseMs)
  expect(sent.map(m => m.type)).toEqual(['join'])
  expect(confirmed).not.toHaveBeenCalled()
  socket.close()
})

it('продлевает допуск с момента отправки, отбрасывает чужие, повторные и опоздавшие ответы', () => {
  const { sent, receive, socket, confirmed, notice, lost } = open()
  const started = performance.now()
  receive(source)
  socket.send(enable)
  expect(sent.slice(1)).toEqual([{ type: 'previewPulse', nonce: 1 }, enable])
  vi.advanceTimersByTime(100)
  receive({ type: 'pulse' })
  receive({ type: 'previewPulse', nonce: 42 })
  expect(confirmed).not.toHaveBeenCalled()
  receive({ type: 'previewPulse', nonce: 1 })
  receive({ type: 'previewPulse', nonce: 1 })
  expect(confirmed.mock.calls).toEqual([[started]])
  vi.advanceTimersByTime(pingMs - 100)
  expect(sent.at(-1)).toEqual({ type: 'previewPulse', nonce: 2 })
  vi.advanceTimersByTime(leaseMs)
  receive({ type: 'previewPulse', nonce: 2 })
  expect(confirmed).toHaveBeenCalledTimes(1)
  receive({ type: 'previewPulse', nonce: 5 })
  receive({ type: 'previewPulse', nonce: 4 })
  expect(confirmed.mock.calls).toEqual([[started], [started + 4 * pingMs]])
  expect(notice).toHaveBeenCalledTimes(2)
  expect(lost).not.toHaveBeenCalled()
  const before = sent.length
  socket.close()
  vi.advanceTimersByTime(leaseMs)
  expect(sent).toHaveLength(before)
  expect(vi.getTimerCount()).toBe(0)
})
