import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hostedPhones } from '../../server/hostedPhone'
import { validNotice } from '../../web/client/notice'
import { Scenes, type Client } from '../../web/server/scenes'
import { inviteMs, type Notice } from '../../web/shared/protocol'

type Exchange = NonNullable<Parameters<typeof hostedPhones>[1]>
const idle = { state: 'waiting', messages: [], session: null, fresh: false }
const joined = { state: 'join', messages: [], session: 'a'.repeat(22), fresh: true }
const next = () => vi.advanceTimersByTimeAsync(1)

function setup(post: Exchange) {
  const scenes = new Scenes(undefined, Date.now, true)
  const notices: Notice[] = []
  const owner: Client = { send: message => notices.push(message), close: vi.fn() }
  const calls = vi.fn(post)
  const detach = scenes.usePhoneLink(hostedPhones(scenes, calls))
  scenes.receive(owner, { type: 'create', character: 'cat' })
  const created = notices.find(item => item.type === 'created')!
  const access = notices.find(item => item.type === 'access')!
  const send = (command: Parameters<Scenes['receive']>[1]) => scenes.receive(owner, command)
  return { scenes, notices, calls, detach, created, access, send }
}

describe('Сайт связывает телефон только с локальной сценой', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('до приглашения не обращается к сайту, QR отделён от ключей ПК и OBS', async () => {
    const { send, calls, created, notices, access, scenes, detach } = setup(async () => idle)
    expect(calls).not.toHaveBeenCalled()
    send({ type: 'invite' })
    expect(notices.some(item => item.type === 'invite')).toBe(false)
    await next()
    const invite = notices.find(item => item.type === 'invite')!
    const packet = calls.mock.calls[0][0]
    expect(validNotice('owner', invite)).toBe(true)
    expect(validNotice('viewer', invite)).toBe(false)
    expect(invite.room).toBe(packet.room)
    expect(packet.open).toBe(createHash('sha256').update(invite.key).digest('hex'))
    for (const secret of [invite.key, created.scene, created.ownerKey, created.viewerKey, access.token]) {
      expect(JSON.stringify(packet).includes(secret)).toBe(false)
    }

    await vi.advanceTimersByTimeAsync(inviteMs)
    scenes.tick()
    expect(calls.mock.calls.at(-1)?.[0].close).toBe(true)
    detach()
  })

  it('при отмене во время регистрации не показывает запоздалый QR', async () => {
    let respond!: (result: typeof idle) => void
    const registration = new Promise<typeof idle>(resolve => { respond = resolve })
    const { send, notices, calls } = setup(() => registration)
    send({ type: 'invite' })
    await next()
    send({ type: 'revoke', role: 'phone' })
    respond(idle)
    await next()
    expect(notices.some(item => item.type === 'invite')).toBe(false)
    expect(calls.mock.calls.at(-1)?.[0].close).toBe(true)
  })

  it('при остановке ждёт завершения регистрации и отзыва приглашения', async () => {
    let respond!: (result: typeof idle) => void
    const registration = new Promise<typeof idle>(resolve => { respond = resolve })
    const { send, calls, detach, notices } = setup(packet => packet.close ? Promise.resolve(idle) : registration)
    send({ type: 'invite' })
    await next()
    const stopped = vi.fn()
    const stop = detach().then(stopped)
    await next()
    expect(stopped).not.toHaveBeenCalled()
    expect(calls).toHaveBeenCalledTimes(1)
    respond(idle)
    await stop
    expect(calls.mock.calls.at(-1)?.[0].close).toBe(true)
    expect(notices.some(item => item.type === 'invite')).toBe(false)
  })

  it('после тайм-аута внутри пачки команд оставляет телефону право вернуться', async () => {
    let response: unknown = idle
    const { send, notices, scenes, created, detach } = setup(async () => response)
    const viewer: Client = { send: vi.fn(), close: vi.fn() }
    scenes.receive(viewer, { type: 'viewer', scene: created.scene, key: created.viewerKey, binding: 'b'.repeat(43) })
    const obs = notices.find(item => item.type === 'state' && item.pendingViewer)
    if (obs?.type !== 'state' || !obs.pendingViewer) throw new Error('Нет запроса OBS')
    send({ type: 'decide', role: 'viewer', id: obs.pendingViewer.id, accept: true })
    send({ type: 'invite' })
    await next()
    response = joined
    await vi.advanceTimersByTimeAsync(670)
    const state = notices.find(item => item.type === 'state' && item.pendingPhone)
    if (state?.type !== 'state' || !state.pendingPhone) throw new Error('Нет запроса телефона')
    send({ type: 'decide', role: 'phone', id: state.pendingPhone.id, accept: true, mode: 'cutout' })
    await next()
    vi.setSystemTime(Date.now() + 11000)
    response = { ...joined, messages: [{ type: 'previewEnable' }, { type: 'previewRetry' }] }
    await vi.advanceTimersByTimeAsync(350)
    expect(notices.at(-1)).toMatchObject({ type: 'state', resumable: true, phone: false })
    response = { ...joined, session: 'c'.repeat(22), state: 'resume' }
    await vi.advanceTimersByTimeAsync(360)
    expect(notices.at(-1)).toMatchObject({ type: 'state', phone: true, pendingPhone: null })
    await detach()
  })

  it('требует подтверждения на ПК и восстанавливает только подтверждённый телефон', async () => {
    let response: unknown = idle
    const { send, notices, calls, scenes, created, detach } = setup(async () => response)
    send({ type: 'invite' })
    await next()
    response = joined
    await vi.advanceTimersByTimeAsync(670)
    const state = notices.find(item => item.type === 'state' && item.pendingPhone)
    if (state?.type !== 'state' || !state.pendingPhone) throw new Error('Нет подтверждения')
    expect(scenes.source(created.scene)?.source).toBe('idle')
    send({ type: 'decide', role: 'phone', id: state.pendingPhone.id, accept: true, mode: 'cutout' })
    await next()
    expect(scenes.source(created.scene)).toMatchObject({ source: 'phone', mode: 'cutout' })
    expect(calls.mock.calls.flatMap(([p]) => p.messages)).toContainEqual({ type: 'approved', recovery: 'local' })
    response = { ...idle, state: 'away' }
    await vi.advanceTimersByTimeAsync(355)
    expect(notices.at(-1)).toMatchObject({ type: 'state', resumable: true, phone: false })
    response = { ...joined, session: 'b'.repeat(22), state: 'resume' }
    await vi.advanceTimersByTimeAsync(670)
    expect(notices.at(-1)).toMatchObject({ type: 'state', phone: true, pendingPhone: null })
    send({ type: 'revoke', role: 'phone' })
    await next()
    expect(calls.mock.calls.at(-1)?.[0].close).toBe(true)
    expect(scenes.source(created.scene)?.source).toBe('idle')
    detach()
  })

  it.each([{ type: 'delete' }, { type: 'retry', image: 'data:image/png' }, { type: 'previewEnable', pose: 1 }])(
    'не пропускает посторонние команды или поля %o', async command => {
      const { calls, send, notices, scenes, created, access } = setup(async packet =>
        packet.open ? idle : { ...joined, messages: [command] })
      send({ type: 'invite' })
      await vi.advanceTimersByTimeAsync(680)
      expect(notices.at(-1)).toEqual({ type: 'error', code: 'unavailable' })
      expect(scenes.authorize(access.token, 'owner')).toBe(created.scene)
      expect(calls.mock.calls.at(-1)?.[0].close).toBe(true)
    },
  )

  it('повторяет пустой опрос после краткого обрыва, без повторного выпуска приглашения', async () => {
    let i = 0
    const { send, calls, notices, detach } = setup(async () => {
      i++
      if (i === 2) throw new Error('Временный обрыв')
      return idle
    })
    send({ type: 'invite' })
    await vi.advanceTimersByTimeAsync(700)
    expect(calls).toHaveBeenCalledTimes(3)
    expect(calls.mock.calls.filter(([p]) => p.open)).toHaveLength(1)
    expect(notices.some(item => item.type === 'error')).toBe(false)
    detach()
  })

  it('при явном отказе записи повторяет пакет и учитывает задержку в интервале опроса', async () => {
    let response: unknown = idle
    let failed = false
    const { send, calls, detach } = setup(async packet => {
      if (packet.messages.some(m => m.type === 'pending') && !failed) {
        failed = true
        await new Promise(resolve => setTimeout(resolve, 210))
        return { closed: true, messages: [{ type: 'error', code: 'unavailable' }] }
      }
      return response
    })
    send({ type: 'invite' })
    await next()
    response = joined
    await vi.advanceTimersByTimeAsync(1000)
    const pending = calls.mock.calls.filter(([p]) => p.messages.some(m => m.type === 'pending'))
    expect(pending).toHaveLength(2)
    expect(pending[1]).toEqual(pending[0])
    expect(calls.mock.calls.at(-1)?.[0].messages).toEqual([])
    await detach()
  })
})
