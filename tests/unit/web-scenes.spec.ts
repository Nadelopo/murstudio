import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Scenes, type Client } from '../../web/server/scenes'
import { maxScenes } from '../../web/server/store'
import { idPattern, inviteMs, leaseMs, secretPattern, type Notice, type Peer,
  type Problem, type Request } from '../../web/shared/protocol'

class Socket implements Client {
  readonly inbox: Notice[] = []
  closed = false

  constructor(private readonly server: Scenes) {}

  send(message: Notice) {
    this.inbox.push(message)
  }

  close() {
    this.closed = true
    this.server.disconnect(this)
  }

  act(message: Request) {
    this.server.receive(this, message)
    return this
  }

  read<T extends Notice['type']>(type: T) {
    const message = [...this.inbox].reverse().find(item => item.type === type)
    if (!message) {
      throw new Error('В очереди нет события ' + type)
    }

    return message as Extract<Notice, { type: T }>
  }

  rejected(code: Problem) {
    expect(this.closed).toBe(true)
    expect(this.read('error').code).toBe(code)
  }
}

function setup(file?: string, local = false) {
  let now = 100
  const server = new Scenes(file, () => now, local)
  const owner = new Socket(server).act({ type: 'create', character: 'frog' })
  const { scene, ownerKey, viewerKey } = owner.read('created')
  const binding = randomBytes(32).toString('base64url')
  const viewer = { type: 'viewer', scene, key: viewerKey, binding } as const
  const control = { type: 'owner', scene, key: ownerKey } as const

  function invite() {
    owner.act({ type: 'invite' })
    return { type: 'join', scene, key: owner.read('invite').key } as const
  }

  function confirm(role: Peer, accept = true) {
    const state = owner.read('state')
    const pending = role === 'viewer' ? state.pendingViewer : state.pendingPhone
    owner.act({ type: 'decide', role, id: pending!.id, accept })
  }

  function paired() {
    const obs = new Socket(server).act(viewer)
    confirm('viewer')
    const join = invite()
    const phone = new Socket(server).act(join)
    confirm('phone')
    const resume = { type: 'resume', scene, key: phone.read('approved').recovery! } as const
    const session = phone.read('pair').session!
    return { phone, obs, resume, session, join }
  }

  return {
    server, owner, viewer, control, invite, confirm, paired,
    advance(ms: number) {
      now += ms
    },
  }
}

function temporary(test: (file: string, dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'mur-scenes-'))
  const file = join(dir, 'scenes.json')
  try {
    test(file, dir)
  } finally {
    if (existsSync(file)) {
      unlinkSync(file)
    }
    rmdirSync(dir)
  }
}

describe('Допуск к локальному выводу', () => {
  it('привязан к подтверждённому сокету и его роли, не совпадает с секретами из URL', () => {
    const { owner, server, viewer, control, confirm } = setup(undefined, true)
    const original = owner.read('access').token
    const receiver = new Socket(server).act(viewer)
    expect(receiver.inbox.map(item => item.type)).toEqual(['pending'])
    confirm('viewer')
    const token = receiver.read('access').token
    expect(server.authorize(token, 'viewer')).toBe(viewer.scene)
    expect(server.authorize(original, 'owner')).toBe(viewer.scene)
    expect(server.authorize(original, 'viewer')).toBeUndefined()
    expect(server.authorize(token, 'owner')).toBeUndefined()
    expect(server.authorize(viewer.key, 'viewer')).toBeUndefined()
    expect(server.authorize(control.key, 'owner')).toBeUndefined()

    const next = new Socket(server).act(control)
    expect(server.authorize(original, 'owner')).toBeUndefined()
    expect(server.authorize(token, 'viewer')).toBe(viewer.scene)
    next.act({ type: 'rotate' })
    expect(server.authorize(token, 'viewer')).toBeUndefined()
    const second = next.read('access').token
    next.act({ type: 'delete' })
    expect(server.authorize(second, 'owner')).toBeUndefined()
    expect(server.source(viewer.scene)).toBeUndefined()
  })

  it('отмена QR не влияет на показ, подтверждение и возврат меняют поколение, отказ не раскрывает сцену', () => {
    const { server, owner, viewer, invite, confirm } = setup(undefined, true)
    const { scene } = viewer
    const version = server.select(scene, 'camera', 'avatar')!
    const cancelled = invite()
    owner.act({ type: 'revoke', role: 'phone' })
    new Socket(server).act(cancelled).rejected('expired')
    const denied = new Socket(server).act(invite())
    confirm('phone', false)
    denied.rejected('denied')
    expect(denied.inbox.some(item => item.type === 'source')).toBe(false)
    expect(server.source(scene)).toMatchObject({ generation: version, source: 'camera' })
    const phone = new Socket(server).act(invite())
    confirm('phone')
    expect(phone.inbox.some(item => item.type === 'access')).toBe(false)
    expect(server.source(scene)).toMatchObject({ generation: version + 1, source: 'phone' })
    const key = phone.read('approved').recovery!
    server.select(scene, 'demo', 'cutout')
    expect(server.source(scene)).toMatchObject({ generation: version + 2, source: 'demo' })
    phone.rejected('revoked')
    new Socket(server).act({ type: 'resume', key, scene }).rejected('expired')
  })
})

describe.each([false, true])('Состояние камеры телефона, локальная студия %s', local => {
  it('показывает статус только подключённой пары и сбрасывает при её обрыве', () => {
    const { owner, paired } = setup(undefined, local)
    const { phone, obs, session } = paired()
    const status = { type: 'status', session, connected: true } as const
    phone.act({ ...status, camera: 'on' })
    expect(owner.read('state').camera).toBe('off')
    obs.act(status)
    expect(owner.read('state').camera).toBe('on')
    const events = owner.inbox.length
    phone.act({ ...status, camera: 'on' })
    expect(owner.inbox).toHaveLength(events)
    phone.act({ ...status, camera: 'off' })
    expect(owner.read('state').camera).toBe('off')
    phone.act({ ...status, camera: 'error' })
    expect(owner.read('state').camera).toBe('error')
    expect(obs.inbox.some(event => 'camera' in event)).toBe(false)
    obs.act({ ...status, connected: false })
    expect(owner.read('state').camera).toBe('off')
  })

  it('игнорирует прежние сообщения после перезагрузки OBS и отзыва прав', () => {
    const { server, owner, paired, viewer } = setup(undefined, local)
    const { phone, obs, session } = paired()
    const status = { type: 'status', session, connected: true } as const
    obs.act(status)
    phone.act({ ...status, camera: 'on' })
    expect(owner.read('state').camera).toBe('on')
    obs.close()
    expect(owner.read('state').camera).toBe('off')
    const next = new Socket(server).act(viewer)
    const reconnected = { ...status, session: next.read('pair').session! }
    next.act(reconnected)
    phone.act(reconnected)
    phone.act({ ...status, camera: 'on' })
    expect(owner.read('state').camera).toBe('off')
    phone.act({ ...reconnected, camera: 'on' })
    expect(owner.read('state').camera).toBe('on')
    owner.act({ type: 'revoke', role: 'phone' })
    phone.act({ ...reconnected, camera: 'on' })
    expect(owner.read('state').camera).toBe('off')
  })

  it('не разрешает OBS или неподтверждённому телефону управлять статусом камеры', () => {
    const { server, owner, paired, invite } = setup(undefined, local)
    const candidate = new Socket(server).act(invite())
    candidate.act({ type: 'status', session: 'A'.repeat(22), connected: true, camera: 'on' }).rejected('denied')
    const { obs, session } = paired()
    obs.act({ type: 'status', session, connected: true, camera: 'error' }).rejected('denied')
    expect(owner.read('state').camera).toBe('off')
  })
})

describe('Отдельное превью телефона на ПК', () => {
  const enable = { type: 'previewEnable' } as const
  const pulse = { type: 'previewPulse', nonce: 1 } as const
  const retry = { type: 'previewRetry' } as const
  const offer = { type: 'offer', sdp: 'offer' } as const
  const answer = { type: 'answer', sdp: 'answer' } as const

  it('подтверждает телефон без OBS и при смене владельца завершает прежнее превью', () => {
    const { owner, invite, confirm, server, control } = setup(undefined, true)
    owner.act(enable)
    const phone = new Socket(server).act(invite())
    confirm('phone')
    expect(phone.read('pair').session).toBeNull()
    phone.act(pulse)
    expect(phone.read('previewPulse')).toEqual(pulse)
    expect(phone.inbox.some(m => m.type === 'preview')).toBe(false)
    const session = phone.act(enable).read('preview').session!
    expect(session).toMatch(idPattern)
    expect(owner.read('preview').session).toBe(session)
    phone.act({ type: 'previewSignal', session, description: offer })
    expect(owner.read('previewSignal').description).toEqual(offer)
    owner.act({ type: 'previewSignal', session, description: answer })
    expect(phone.read('previewSignal').description).toEqual(answer)
    const next = new Socket(server).act(control)
    owner.rejected('replaced')
    expect(phone.read('preview').session).toBeNull()
    expect(next.inbox.some(m => m.type === 'preview')).toBe(false)
    const replacement = next.act(enable).read('preview').session!
    expect(replacement).not.toBe(session)
    phone.act({ type: 'previewSignal', session, description: offer })
    expect(next.inbox.some(m => m.type === 'previewSignal')).toBe(false)
    next.act({ type: 'revoke', role: 'phone' })
    phone.rejected('revoked')
    expect(next.read('preview').session).toBeNull()
  })

  it('при смене OBS сначала отзывает доступ, затем обновляет превью и отклоняет старый SDP', () => {
    const { owner, invite, confirm, server, viewer } = setup(undefined, true)
    owner.act(enable)
    const phone = new Socket(server).act(invite())
    confirm('phone')
    const session = phone.act(enable).read('preview').session!
    const obs = new Socket(server).act(viewer)
    confirm('viewer')
    expect(phone.read('preview').session).toBe(session)
    const offset = phone.inbox.length
    owner.act({ type: 'rotate' })
    obs.rejected('revoked')
    const next = owner.read('preview').session!
    expect(next).toMatch(idPattern)
    expect(next).not.toBe(session)
    expect(phone.inbox.slice(offset, offset + 2)).toEqual([
      { type: 'withdrawn' }, { type: 'preview', session: next },
    ])
    phone.act({ type: 'previewSignal', session, description: offer })
    expect(owner.inbox.some(m => m.type === 'previewSignal')).toBe(false)
    phone.act({ type: 'previewSignal', session: next, description: offer })
    expect(owner.read('previewSignal').session).toBe(next)
  })

  it('не прерывает OBS при перезапуске или пропаже pulse панели и наоборот', () => {
    const { owner, paired, server, advance } = setup(undefined, true)
    const { phone, obs, session } = paired()
    phone.act(enable).act(retry)
    expect(owner.inbox.some(m => m.type === 'preview')).toBe(false)
    const first = owner.act(enable).read('preview').session!
    expect(first).not.toBe(session)
    expect(phone.act(enable).read('preview').session).toBe(first)
    const second = phone.act(retry).read('preview').session!
    expect(second).not.toBe(first)
    expect(obs.inbox.some(m => m.type === 'preview')).toBe(false)
    advance(leaseMs - 1)
    phone.act(pulse)
    expect(phone.read('preview').session).toBe(second)
    advance(1)
    server.tick()
    expect(owner.read('preview').session).toBeNull()
    expect(phone.read('preview').session).toBeNull()
    expect(phone.read('pair').session).toBe(session)
    const fresh = owner.act(pulse).read('preview').session!
    expect(fresh).toMatch(idPattern)
    expect(fresh).not.toBe(second)
    obs.close()
    expect(phone.read('preview').session).toBe(fresh)
    phone.close()
    expect(owner.read('preview').session).toBeNull()
  })

  it('не пускает неподтверждённое устройство или OBS и проверяет направление SDP', () => {
    const { server, owner, paired, invite } = setup(undefined, true)
    new Socket(server).act(invite()).act(enable).rejected('denied')
    const { phone, obs } = paired()
    obs.act(pulse).rejected('denied')
    owner.act(enable)
    const session = phone.act(enable).read('preview').session!
    phone.act({ type: 'previewSignal', session, description: answer }).rejected('invalid')
    expect(owner.read('preview').session).toBeNull()
  })

  it('не меняет протокол отдельного сайта', () => {
    const { owner, paired } = setup()
    const { phone } = paired()
    const before = [owner.inbox.length, phone.inbox.length]
    owner.act(enable).act(pulse)
    phone.act(enable).act(retry)
    expect([owner.inbox.length, phone.inbox.length]).toEqual(before)
  })
})

describe('Права на сцену', () => {
  it('выдаёт раздельные ключи и не разрешает повторную авторизацию на том же сокете', () => {
    const { server, owner, control, viewer, invite } = setup()
    const phone = invite()
    expect(control.scene).toMatch(idPattern)
    expect(new Set([control.key, viewer.key, phone.key]).size).toBe(3)
    for (const token of [control.key, viewer.key, phone.key]) {
      expect(token).toMatch(secretPattern)
    }
    new Socket(server).act({ ...control, key: viewer.key }).rejected('denied')
    new Socket(server).act({ ...viewer, key: phone.key }).rejected('denied')
    new Socket(server).act({ ...phone, key: control.key }).rejected('expired')
    new Socket(server).act({ type: 'rotate' }).rejected('denied')
    owner.act(viewer).rejected('invalid')
    owner.act(control)
    expect(owner.inbox.at(-1)).toEqual({ type: 'error', code: 'invalid' })
  })

  it('не позволяет участникам действовать до подтверждения или выдавать себя за панель', () => {
    const { server, owner, viewer, invite, confirm, control } = setup()
    const viewerSocket = new Socket(server).act(viewer)
    expect(viewerSocket.inbox.map(item => item.type)).toEqual(['pending'])
    expect(owner.read('state').pendingViewer?.phrase).toBe(viewerSocket.read('pending').phrase)
    new Socket(server).act(viewer).rejected('busy')
    viewerSocket.act({ type: 'retry' }).rejected('denied')
    expect(owner.read('state').pendingViewer).toBeNull()

    const phone = new Socket(server).act(invite())
    confirm('phone')
    phone.act({ type: 'set', character: 'cat' }).rejected('denied')
    const obs = new Socket(server).act(viewer)
    confirm('viewer')
    obs.act({ type: 'delete' }).rejected('denied')
    expect(owner.read('state').character).toBe('frog')
    const panel = new Socket(server).act(control)
    owner.rejected('replaced')
    expect(panel.inbox.map(item => item.type)).toEqual(['state'])
  })

  it('не смешивает секреты и сессии даже для одинаковых персонажей', () => {
    const { server, viewer, control } = setup()
    const other = new Socket(server).act({ type: 'create', character: 'frog' }).read('created')
    new Socket(server).act({ ...viewer, scene: other.scene }).rejected('denied')
    new Socket(server).act({ ...control, scene: other.scene }).rejected('denied')
  })

  it('ограничивает число сцен и освобождает место после удаления', () => {
    const { server, owner } = setup()
    const create = { type: 'create', character: 'cat' } as const
    for (let i = 1; i < maxScenes; i++) {
      new Socket(server).act(create)
    }

    new Socket(server).act(create).rejected('capacity')
    owner.act({ type: 'delete' })
    expect(new Socket(server).act(create).read('created').scene).toMatch(idPattern)
  })
})

describe('Одноразовый QR и окно подтверждения', () => {
  it('при возврате панели сообщает только остаток срока QR, без ключа и продления', () => {
    const { server, owner, control, invite, advance } = setup()
    const qr = invite()
    owner.close()
    advance(inviteMs - 2344.75)
    const panel = new Socket(server).act(control)
    expect(panel.read('activeInvite')).toEqual({ type: 'activeInvite', ttl: 2345 })
    expect(JSON.stringify(panel.inbox)).not.toContain(qr.key)
    panel.close()
    advance(2344.75)
    const restored = new Socket(server).act(control)
    expect(restored.inbox.map(item => item.type)).toEqual(['state'])
    new Socket(server).act(qr).rejected('expired')
  })

  it('принимает только последнюю выдачу, ровно один раз, с истечением через 90 с без tick', () => {
    const { server, owner, invite, advance } = setup()
    const previous = invite()
    const current = invite()
    expect(owner.read('invite').ttl).toBe(90_000)
    new Socket(server).act(previous).rejected('expired')
    advance(89_999)
    const phone = new Socket(server).act(current)
    expect(owner.read('state').pendingPhone?.phrase).toBe(phone.read('pending').phrase)
    new Socket(server).act(current).rejected('expired')
    advance(1)
    server.tick()
    phone.rejected('expired')
    expect(owner.read('state').pendingPhone).toBeNull()
    const unused = invite()
    advance(90_000)
    new Socket(server).act(unused).rejected('expired')
  })

  it('устаревшее подтверждение не одобрит другой телефон, отказ не возвращает QR', () => {
    const { server, owner, invite, confirm } = setup()
    const first = new Socket(server).act(invite())
    const request = owner.read('state').pendingPhone!
    const secondKey = invite()
    first.rejected('revoked')
    const second = new Socket(server).act(secondKey)
    owner.act({ type: 'decide', role: 'phone', id: request.id, accept: true })
    expect(owner.read('error').code).toBe('expired')
    expect(second.inbox).toHaveLength(1)
    confirm('phone', false)
    second.rejected('denied')
    new Socket(server).act(secondKey).rejected('expired')
    const third = invite()
    new Socket(server).act(third).close()
    new Socket(server).act(third).rejected('expired')
  })

  it('не закрепляет получателя после истечения подтверждения или отмены', () => {
    const { server, owner, viewer, advance, confirm } = setup()
    const obs = new Socket(server).act(viewer)
    advance(inviteMs)
    confirm('viewer')
    obs.rejected('expired')
    expect(owner.read('state').bound).toBe(false)
    const again = new Socket(server).act(viewer)
    confirm('viewer', false)
    again.rejected('denied')
    expect(owner.read('state').bound).toBe(false)
  })
})

describe('Действующая пара и отзыв', () => {
  it('показывает сбой, потерю телефона и возможность отозвать временное право', () => {
    const { server, owner, paired } = setup()
    const { phone, session, resume } = paired()
    expect(owner.read('state').failed).toBe(false)
    phone.act({ type: 'status', session, connected: false })
    expect(owner.read('state').failed).toBe(true)
    phone.close()
    expect(owner.read('state').resumable).toBe(true)
    owner.act({ type: 'revoke', role: 'phone' })
    expect(owner.read('state').resumable).toBe(false)
    new Socket(server).act(resume).rejected('expired')
  })

  it('после обрыва завершает сеанс без включения передачи, не задевая новый сеанс', () => {
    const { server, owner, paired } = setup()
    const { phone, resume } = paired()
    phone.close()
    const next = new Socket(server).act(resume)
    const fresh = next.read('approved').recovery!
    expect(fresh).not.toBe(resume.key)
    new Socket(server).act({ ...resume, type: 'retire' }).rejected('expired')
    expect(next.closed).toBe(false)
    next.close()
    const cancel = new Socket(server).act({ ...resume, type: 'retire', key: fresh })
    cancel.rejected('stopped')
    expect(cancel.inbox.map(item => item.type)).toEqual(['error'])
    expect(owner.read('state').resumable).toBe(false)
    new Socket(server).act({ ...resume, key: fresh }).rejected('expired')
  })

  it('сохраняет канал без панели, маршрутизирует только текущую пару, не отдаёт сигналы владельцу', () => {
    const { server, owner, paired, control } = setup()
    const { phone, obs, session } = paired()
    expect(session).toMatch(idPattern)
    expect(obs.read('pair')).toEqual({ type: 'pair', session, character: 'frog' })
    phone.act({ type: 'status', session, connected: true })
    expect(owner.read('state').connected).toBe(false)
    obs.act({ type: 'status', session, connected: true })
    expect(owner.read('state').connected).toBe(true)
    owner.act({ type: 'set', character: 'potato' })
    expect(obs.read('pair')).toEqual({ type: 'pair', session, character: 'potato' })
    owner.close()
    const offer = { type: 'signal', session, description: { type: 'offer', sdp: 'offer' } } as const
    const answer = { type: 'signal', session, description: { type: 'answer', sdp: 'answer' } } as const
    phone.act(offer)
    expect(obs.read('signal')).toEqual(offer)
    obs.act(answer)
    expect(phone.read('signal')).toEqual(answer)
    const panel = new Socket(server).act(control)
    expect(panel.read('state').connected).toBe(true)

    obs.act({ type: 'retry' })
    expect(panel.read('state').connected).toBe(false)
    expect(obs.read('pair').session).not.toBe(session)
    const count = obs.inbox.length
    phone.act(offer)
    obs.act({ type: 'lease', nonce: 42, session })
    expect(obs.inbox).toHaveLength(count)
    expect(panel.inbox.every(item => item.type === 'state')).toBe(true)
  })

  it('отклоняет чужую роль и неверный порядок сигналов', () => {
    const { paired } = setup()
    const { phone, obs, session } = paired()
    obs.act({ type: 'signal', session, description: { type: 'offer', sdp: 'offer' } }).rejected('invalid')
    expect(phone.read('pair').session).toBeNull()
    const second = setup().paired()
    second.obs.act({ type: 'signal', session: second.session, description: { type: 'answer', sdp: 'answer' } })
      .rejected('invalid')
  })

  it('не даёт второму клиенту перехватить живую пару, после обновления OBS создаёт новую', () => {
    const { server, paired, viewer, owner } = setup()
    const { phone, obs, resume, session, join } = paired()
    new Socket(server).act(join).rejected('expired')
    new Socket(server).act(resume).rejected('busy')
    new Socket(server).act(viewer).rejected('busy')
    new Socket(server).act({ ...viewer, binding: randomBytes(32).toString('base64url') }).rejected('denied')
    owner.act({ type: 'invite' })
    expect(owner.read('error').code).toBe('busy')
    expect(phone.read('pair').session).toBe(session)
    obs.close()
    expect(phone.read('pair').session).toBeNull()
    const updated = new Socket(server).act(viewer)
    expect(updated.inbox.map(item => item.type)).toEqual(['approved', 'pair'])
    expect(updated.read('pair').session).not.toBe(session)
    expect(updated.read('pair').session).toBe(phone.read('pair').session)
  })

  it('перестаёт продлевать разрешения при отзыве, замена ссылки требует нового подтверждения', () => {
    const { server, paired, viewer, owner, confirm } = setup()
    const { phone, obs, session, resume } = paired()
    const lease = { type: 'lease', session, nonce: 1 } as const
    phone.act(lease)
    expect(phone.read('lease')).toEqual(lease)
    owner.act({ type: 'rotate' })
    obs.rejected('revoked')
    expect(phone.read('pair').session).toBeNull()
    const count = phone.inbox.length
    phone.act(lease)
    expect(phone.inbox).toHaveLength(count)
    new Socket(server).act(viewer).rejected('denied')

    const link = { ...viewer, key: owner.read('rotated').viewerKey }
    const replacement = new Socket(server).act(link)
    expect(replacement.inbox.map(item => item.type)).toEqual(['pending'])
    confirm('viewer')
    owner.act({ type: 'revoke', role: 'viewer' })
    replacement.rejected('revoked')
    new Socket(server).act(link).rejected('denied')
    owner.act({ type: 'revoke', role: 'phone' })
    phone.rejected('revoked')
    new Socket(server).act(resume).rejected('expired')
  })

  it('затухание lease обрывает пару даже при живом сокете и обновлениях status', () => {
    const { advance, server, paired } = setup()
    const { phone, obs, session } = paired()
    phone.act({ type: 'lease', session, nonce: 1 })
    advance(leaseMs - 1)
    phone.act({ type: 'status', session, connected: true })
    obs.act({ type: 'lease', session, nonce: 2 })
    advance(1)
    server.tick()
    phone.rejected('offline')
    expect(obs.read('pair').session).toBeNull()
    expect(obs.closed).toBe(false)
  })

  it('остановка на границе срока запрещает восстановление, а не превращается в обрыв', () => {
    const { advance, server, paired } = setup()
    const { phone, session, resume } = paired()
    phone.act({ type: 'lease', session, nonce: 1 })
    advance(leaseMs)
    phone.act({ type: 'stop' }).rejected('stopped')
    new Socket(server).act(resume).rejected('expired')
  })

  it('восстанавливает телефон до 2 мин, но не после остановки, нового QR или истечения срока', () => {
    const { server, paired, advance, owner, invite, confirm } = setup()
    const { phone, resume, obs } = paired()
    phone.close()
    expect(obs.read('pair').session).toBeNull()
    advance(119_999)
    const restored = new Socket(server).act(resume)
    expect(restored.read('pair').session).toMatch(idPattern)
    restored.act({ type: 'stop' }).rejected('stopped')
    new Socket(server).act(resume).rejected('expired')
    expect(owner.read('state').phone).toBe(false)
    const other = new Socket(server).act(invite())
    confirm('phone')
    const token = { ...resume, key: other.read('approved').recovery! }
    other.close()
    advance(120_000)
    new Socket(server).act(token).rejected('expired')

    const last = new Socket(server).act(invite())
    confirm('phone')
    const recovery = last.read('approved').recovery!
    last.close()
    invite()
    new Socket(server).act({ ...resume, key: recovery }).rejected('expired')
  })
})

describe('Хранилище вне сборки', () => {
  it('на диске только настройки и SHA-256 постоянных прав, восстановление не оживляет телефон', () => {
    temporary((file, dir) => {
      const { control, viewer, owner, paired } = setup(file)
      const { resume, join, phone } = paired()
      owner.act({ type: 'set', character: 'shark' })
      const json = readFileSync(file, 'utf8')
      const digest = (text: string) => createHash('sha256').update(text).digest('hex')
      expect(readdirSync(dir)).toEqual(['scenes.json'])
      expect(JSON.parse(json)).toEqual({ version: 1, scenes: [{
        id: control.scene, character: 'shark', ownerHash: digest(control.key),
        viewerHash: digest(viewer.key), bindingHash: digest(viewer.binding),
      }] })
      for (const secret of [control.key, viewer.key, viewer.binding, join.key, resume.key, phone.read('pending').phrase]) {
        expect(json).not.toContain(secret)
      }

      const restarted = new Scenes(file)
      const panel = new Socket(restarted).act(control)
      expect(panel.read('state')).toMatchObject({ character: 'shark', bound: true, phone: false, viewer: false })
      expect(new Socket(restarted).act(viewer).read('pair').session).toBeNull()
      new Socket(restarted).act(resume).rejected('expired')
      panel.act({ type: 'revoke', role: 'viewer' })
      new Socket(new Scenes(file)).act(viewer).rejected('denied')
    })
  })

  it('удаление закрывает участников и аннулирует все ключи после перезапуска', () => {
    temporary(file => {
      const { paired, owner, control, viewer } = setup(file)
      const { phone, obs } = paired()
      owner.act({ type: 'delete' })
      for (const peer of [owner, phone, obs]) {
        peer.rejected('revoked')
      }
      const restarted = new Scenes(file)
      new Socket(restarted).act(control).rejected('denied')
      new Socket(restarted).act(viewer).rejected('denied')
    })
  })

  it('не затирает повреждённое хранилище, не раскрывает его содержимое в ошибке', () => {
    temporary(file => {
      const broken = '{"owner":"raw secret"'
      writeFileSync(file, broken)
      expect(() => new Scenes(file)).toThrow('Не удалось прочитать хранилище сцен.')
      expect(readFileSync(file, 'utf8')).toBe(broken)
    })
  })

  it('не объявляет новый ключ и не отзывает старый при ошибке замены файла', () => {
    temporary((file, dir) => {
      const { server, viewer, owner, paired } = setup(file)
      const { obs } = paired()
      // Каталог вместо целевого файла заставляет rename завершиться ошибкой.
      unlinkSync(file)
      mkdirSync(file)
      try {
        owner.act({ type: 'rotate' })
        expect(owner.read('error').code).toBe('unavailable')
        expect(owner.inbox.some(item => item.type === 'rotated')).toBe(false)
        expect(obs.closed).toBe(false)
        expect(readdirSync(dir)).toEqual(['scenes.json'])
        obs.close()
        expect(new Socket(server).act(viewer).read('pair').session).toMatch(idPattern)
      } finally {
        rmdirSync(file)
      }
    })
  })
})
