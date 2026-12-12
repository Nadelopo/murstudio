import { createHash, randomBytes, randomInt } from 'node:crypto'
import { inviteMs, leaseMs, type Action, type CameraStatus, type Entry, type Notice, type Peer,
  type Pending, type PreviewAction, type Problem, type Request, type Role, type SourceState } from '../shared/protocol'
import { maxScenes, SceneStore, type SavedScene } from './store'

export type Client = {
  send: (notice: Notice) => void
  close: () => void
}

export type PhoneLink = (scene: string, key: string, ready: (room: string, ticket: string) => void,
  ended: (failure: boolean) => void) => () => Promise<void>

type Temporary = {
  hash: string
  until: number
}

type Candidate = {
  client: Client
  check: Pending
  until: number
  bindingHash?: string
}

type Pair = {
  id: string
  until: Record<Peer, number>
  connected: Record<Peer, boolean | null>
  camera: CameraStatus
  next: 'offer' | 'answer' | null
}

type Scene = {
  saved: SavedScene
  source?: SourceState
  owner?: Client
  phone?: Client
  viewer?: Client
  waiting: Partial<Record<Peer, Candidate>>
  invite?: Temporary
  recovery?: Temporary
  endLink?: () => Promise<void>
  pair?: Pair
  preview?: Pick<Pair, 'id' | 'next'>
}

type Membership = {
  scene: Scene
  role: Role
  token?: string
  previewUntil?: number
}

type PreviewRequest = PreviewAction | Extract<Action, { type: 'previewPulse' }>

type StudioEvents = {
  invalidate(token: string): void
  switch(scene: string, state: SourceState): void
  remove(scene: string): void
}

const peers: Peer[] = ['phone', 'viewer']
const resumeMs = 120_000
const key = () => randomBytes(32).toString('base64url')
const id = () => randomBytes(16).toString('base64url')
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')

function phrase() {
  const words = ['Лимон', 'Акула', 'Кот', 'Панда', 'Облако', 'Звезда', 'Маяк', 'Вишня']
  return words[randomInt(words.length)] + ' ' + randomInt(1000, 10000)
}

function report(scene: Scene) {
  const connected = !!scene.pair?.connected.phone && !!scene.pair?.connected.viewer
  scene.owner?.send({
    type: 'state',
    character: scene.saved.character,
    bound: !!scene.saved.bindingHash,
    hasLink: !!scene.saved.viewerHash,
    // Только подтверждённому владельцу, без ключа и без смены формата хранилища.
    linkTag: scene.saved.viewerHash?.slice(0, 32) ?? null,
    resumable: !!scene.recovery && !scene.phone,
    failed: scene.pair?.connected.phone === false || scene.pair?.connected.viewer === false,
    viewer: !!scene.viewer,
    phone: !!scene.phone,
    connected,
    camera: connected && scene.pair ? scene.pair.camera : 'off',
    pendingViewer: scene.waiting.viewer?.check ?? null,
    pendingPhone: scene.waiting.phone?.check ?? null,
  })
}

function announce(scene: Scene) {
  const notice: Notice = { type: 'pair', session: scene.pair?.id ?? null, character: scene.saved.character }
  scene.viewer?.send(notice)
  scene.phone?.send(notice)
  report(scene)
}

function newPair(scene: Scene, now: number) {
  // При каждом восстановлении сокета новая пара. Старая сигнализация больше
  // не подходит, даже когда телефон и приёмник используют прежние ключи.
  const initial = now + 10_000
  scene.pair = scene.phone && scene.viewer && (!scene.source || scene.source.source === 'phone') ? {
    id: id(),
    until: { phone: initial, viewer: initial },
    connected: { phone: null, viewer: null },
    camera: 'off',
    next: 'offer',
  } : undefined
  announce(scene)
}

function newPreview(scene: Scene) {
  scene.preview = { id: id(), next: 'offer' }
  const notice: Notice = { type: 'preview', session: scene.preview.id }
  scene.owner?.send(notice)
  scene.phone?.send(notice)
}

function endPreview(scene: Scene) {
  if (!scene.preview) return

  scene.preview = undefined
  const notice: Notice = { type: 'preview', session: null }
  scene.owner?.send(notice)
  scene.phone?.send(notice)
}

// Входные команды проверяет транспорт. Здесь проверяются полномочия,
// допустимость переходов и время жизни прав, без зависимости от WebSocket.
export class Scenes {
  private readonly store: SceneStore
  private readonly scenes = new Map<string, Scene>()
  private readonly members = new WeakMap<Client, Membership>()
  private readonly closed = new WeakSet<Client>()
  private readonly access = new Map<string, Membership>()
  private events?: StudioEvents
  private link?: PhoneLink
  private readonly closing = new Set<Promise<void>>()

  constructor(file?: string, private readonly now: () => number = Date.now, private readonly local = false) {
    this.store = new SceneStore(file)
    for (const saved of this.store.values()) {
      this.scenes.set(saved.id, this.initialize(saved))
    }
  }

  private initialize(saved: SavedScene): Scene {
    const scene: Scene = { saved, waiting: {} }
    if (this.local) {
      scene.source = { type: 'source', source: 'idle', generation: 0, mode: 'voice' }
    }

    return scene
  }

  observe(events: StudioEvents) {
    this.events = events
  }

  usePhoneLink(link: PhoneLink) {
    this.link = link
    return async () => {
      this.link = undefined
      for (const scene of this.scenes.values()) {
        this.endLink(scene)
      }
      await Promise.all(this.closing)
    }
  }

  private endLink(scene: Scene) {
    const close = scene.endLink
    scene.endLink = undefined
    if (close) {
      const done = close()
      this.closing.add(done)
      done.then(() => this.closing.delete(done))
    }
  }

  // Допуск существует ровно до отключения конкретного подтверждённого сокета.
  // Секреты из ссылок не используются в запросах SSE и файлов.
  private admit(scene: Scene, client: Client, role: Role) {
    const member: Membership = { scene, role }
    this.members.set(client, member)
    if (!scene.source) return

    if (role !== 'phone') {
      member.token = key()
      this.access.set(member.token, member)
      client.send({ type: 'access', token: member.token })
    }
    client.send(scene.source)
  }

  authorize(token: string, role: 'owner' | 'viewer') {
    const member = this.access.get(token)
    return member?.role === role ? member.scene.saved.id : undefined
  }

  setCharacter(id: string, character: SavedScene['character']) {
    const scene = this.scenes.get(id)
    if (!scene) return

    if (character !== scene.saved.character) {
      this.persist(scene, { ...scene.saved, character })
    }
    announce(scene)
  }

  source(id: string) {
    return this.scenes.get(id)?.source
  }

  character(id: string) {
    return this.scenes.get(id)?.saved.character
  }

  select(id: string, source: SourceState['source'], mode: SourceState['mode']) {
    const scene = this.scenes.get(id)
    if (!scene?.source) return

    const generation = scene.source.generation + 1
    scene.source = { type: 'source', source, mode, generation }
    this.events?.switch(id, scene.source)
    scene.owner?.send(scene.source)
    scene.viewer?.send(scene.source)
    scene.phone?.send(scene.source)
    if (source !== 'phone' && (scene.phone || scene.recovery)) {
      this.revoke(scene, 'phone')
    }
    return generation
  }

  receive(client: Client, message: Request) {
    if (this.closed.has(client)) return

    const member = this.members.get(client)
    try {
      // Явная остановка сильнее таймаута, иначе на границе lease
      // у ушедшего телефона осталось бы двухминутное право восстановления.
      if (message.type === 'stop' && member?.scene.phone === client) {
        this.revoke(member.scene, 'phone', 'stopped')
        return
      }

      if (member) {
        this.expire(member.scene)
        if (this.closed.has(client)) return
      }

      if ('key' in message || message.type === 'create') {
        if (member) {
          this.reject(client, 'invalid')
        } else {
          this.enter(client, message)
        }
        return
      }

      if (!member || member.scene[member.role] !== client) {
        this.reject(client, 'denied')
        return
      }

      if (message.type === 'previewEnable' || message.type === 'previewRetry' ||
          message.type === 'previewSignal' || message.type === 'previewPulse') {
        this.preview(member, client, message)
      } else if (member.role === 'owner') {
        this.control(member.scene, client, message)
      } else {
        this.route(member.scene, client, member.role, message)
      }
    } catch {
      // Не выдаём детали хранилища и не подтверждаем незафиксированные изменения.
      if (member?.role === 'owner') {
        client.send({ type: 'error', code: 'unavailable' })
      } else {
        this.reject(client, 'unavailable')
      }
    }
  }

  disconnect(client: Client) {
    const member = this.members.get(client)
    this.members.delete(client)
    this.closed.add(client)
    if (!member) return

    const { scene, role } = member
    if (member.token) {
      this.access.delete(member.token)
      this.events?.invalidate(member.token)
    }
    if (role === 'owner') {
      scene.owner = undefined
      endPreview(scene)
    } else if (scene[role] === client) {
      scene[role] = undefined
      if (role === 'phone') {
        endPreview(scene)
      }
      if (role === 'phone' && scene.recovery) {
        scene.recovery.until = this.now() + resumeMs
      }

      newPair(scene, this.now())
    } else if (scene.waiting[role]?.client === client) {
      delete scene.waiting[role]
      if (role === 'phone') this.endLink(scene)
      report(scene)
    }
  }

  tick() {
    for (const scene of this.scenes.values()) {
      this.expire(scene)
    }
  }

  private expire(scene: Scene) {
    const now = this.now()
    if (scene.preview && !this.previewAllowed(scene, now)) {
      endPreview(scene)
    }
    if (scene.invite && scene.invite.until <= now) {
      scene.invite = undefined
      this.endLink(scene)
    }
    if (scene.recovery && scene.recovery.until <= now) {
      scene.recovery = undefined
      this.endLink(scene)
      if (scene.source?.source === 'phone') {
        this.select(scene.saved.id, 'idle', scene.source.mode)
      }
      report(scene)
    }

    const pair = scene.pair
    for (const role of peers) {
      const candidate = scene.waiting[role]
      if (candidate && candidate.until <= now) {
        this.reject(candidate.client, 'expired')
      }
      if (pair && pair.until[role] <= now) {
        this.reject(scene[role]!, 'offline')
      }
    }
  }

  private reject(client: Client, code: Problem) {
    this.disconnect(client)
    client.send({ type: 'error', code })
    client.close()
  }

  private persist(scene: Scene, saved: SavedScene) {
    this.store.put(saved)
    scene.saved = saved
  }

  private enter(client: Client, message: Entry) {
    if (message.type === 'create') {
      if (this.scenes.size >= maxScenes) {
        this.reject(client, 'capacity')
        return
      }

      const ownerKey = key()
      const viewerKey = key()
      const saved: SavedScene = {
        id: id(), character: message.character,
        ownerHash: hash(ownerKey), viewerHash: hash(viewerKey), bindingHash: null,
      }
      this.store.put(saved)
      const scene = this.initialize(saved)
      scene.owner = client
      this.scenes.set(saved.id, scene)
      client.send({ type: 'created', scene: saved.id, ownerKey, viewerKey })
      this.admit(scene, client, 'owner')
      report(scene)
      return
    }

    const scene = this.scenes.get(message.scene)
    if (!scene) {
      this.reject(client, 'denied')
      return
    }

    this.expire(scene)
    const digest = hash(message.key)
    if (message.type === 'owner') {
      if (digest !== scene.saved.ownerHash) {
        this.reject(client, 'denied')
        return
      }

      if (scene.owner) {
        this.reject(scene.owner, 'replaced')
      }
      scene.owner = client
      this.admit(scene, client, 'owner')
      // При возврате панели восстанавливаем только таймер. Секрет остаётся у телефона.
      if (scene.invite) {
        const ttl = Math.min(inviteMs, Math.ceil(scene.invite.until - this.now()))
        if (ttl > 0) {
          client.send({ type: 'activeInvite', ttl })
        }
      }
      report(scene)
      return
    }

    if (message.type === 'viewer') {
      const bindingHash = hash(message.binding)
      if (scene.saved.viewerHash !== digest ||
        (scene.saved.bindingHash && scene.saved.bindingHash !== bindingHash)) {
        this.reject(client, 'denied')
        return
      }
      if (scene.viewer || scene.waiting.viewer) {
        this.reject(client, 'busy')
        return
      }

      if (scene.saved.bindingHash) {
        this.approve(scene, client, 'viewer')
      } else {
        this.wait(scene, client, 'viewer', this.now() + inviteMs, bindingHash)
      }
      return
    }

    if (message.type === 'retire') {
      // Если связь оборвалась перед остановкой, закрываем прежний сеанс
      // по его ключу без восстановления потока и без прав на следующую пару.
      if (scene.recovery?.hash !== digest) {
        this.reject(client, 'expired')
        return
      }
      this.revoke(scene, 'phone', 'stopped')
      this.reject(client, 'stopped')
      return
    }

    if (message.type === 'resume') {
      if (scene.recovery?.hash !== digest) {
        this.reject(client, 'expired')
      } else if (scene.phone || scene.waiting.phone) {
        this.reject(client, 'busy')
      } else {
        this.approve(scene, client, 'phone')
      }
      return
    }

    if (scene.invite?.hash !== digest) {
      this.reject(client, 'expired')
      return
    }

    // Первое явное подключение расходует QR даже при отказе или обрыве.
    const { until } = scene.invite
    scene.invite = undefined
    this.wait(scene, client, 'phone', until)
  }

  private wait(scene: Scene, client: Client, role: Peer, until: number, bindingHash?: string) {
    const check = { id: id(), phrase: phrase() }
    scene.waiting[role] = { client, check, until, bindingHash }
    this.members.set(client, { scene, role })
    client.send({ type: 'pending', phrase: check.phrase })
    report(scene)
  }

  private approve(scene: Scene, client: Client, role: Peer, mode: 'avatar' | 'cutout' = 'avatar') {
    delete scene.waiting[role]
    if (role === 'phone' && scene.source && scene.source.source !== 'phone') {
      this.select(scene.saved.id, 'phone', mode)
    }
    scene[role] = client
    if (role === 'phone') {
      const token = key()
      scene.recovery = { hash: hash(token), until: Infinity }
      client.send({ type: 'approved', recovery: token })
    } else {
      client.send({ type: 'approved' })
    }
    this.admit(scene, client, role)
    newPair(scene, this.now())
  }

  private revoke(scene: Scene, role: Peer, code: Problem = 'revoked') {
    if (role === 'phone') {
      this.endLink(scene)
      scene.invite = undefined
      scene.recovery = undefined
    } else {
      scene.phone?.send({ type: 'withdrawn' })
      // Панель сразу закрывает старый канал. Предложение для нового
      // придёт с телефона только после обработки отзыва и остановки камеры.
      if (scene.preview) newPreview(scene)
    }

    const client = scene[role] ?? scene.waiting[role]?.client
    if (client) {
      this.reject(client, code)
    } else {
      report(scene)
    }
    if (role === 'phone' && scene.source?.source === 'phone') {
      this.select(scene.saved.id, 'idle', scene.source.mode)
    }
  }

  private control(scene: Scene, client: Client, message: Action) {
    const { saved } = scene
    switch (message.type) {
      case 'set':
        // В локальной студии один выбор одновременно меняет рисунок и фон
        // через /_mur/character. Отдельный сайт сохраняет прежний протокол.
        if (scene.source) {
          client.send({ type: 'error', code: 'denied' })
          return
        }
        this.setCharacter(saved.id, message.character)
        return
      case 'invite': {
        if (scene.phone) {
          client.send({ type: 'error', code: 'busy' })
          return
        }

        this.revoke(scene, 'phone')
        const token = key()
        scene.invite = { hash: hash(token), until: this.now() + inviteMs }
        if (!this.link) {
          client.send({ type: 'invite', key: token, ttl: inviteMs })
          return
        }

        // Пока сайт не подтвердил регистрацию, QR не выдаём. Отмена и
        // повторный запрос лишают запоздалый ответ права менять сцену.
        const close = this.link(saved.id, token, (room, ticket) => {
          if (scene.endLink !== close || !scene.invite || scene.owner !== client) return
          const ttl = Math.ceil(scene.invite.until - this.now())
          if (ttl > 0) client.send({ type: 'invite', key: ticket, ttl, room })
        }, failure => {
          if (scene.endLink !== close) return
          this.revoke(scene, 'phone')
          if (failure) scene.owner?.send({ type: 'error', code: 'unavailable' })
        })
        scene.endLink = close
        return
      }
      case 'decide': {
        const { role } = message
        const candidate = scene.waiting[role]
        if (candidate?.check.id !== message.id) {
          client.send({ type: 'error', code: 'expired' })
          return
        }
        if (!message.accept) {
          this.reject(candidate.client, 'denied')
          return
        }

        if (role === 'viewer') {
          this.persist(scene, { ...saved, bindingHash: candidate.bindingHash! })
        }
        this.approve(scene, candidate.client, role, message.mode)
        return
      }
      case 'phoneMode':
        if (scene.source?.source === 'phone' && scene.source.mode !== message.mode) {
          this.select(saved.id, 'phone', message.mode)
        }
        return
      case 'rotate': {
        const viewerKey = key()
        this.persist(scene, { ...saved, viewerHash: hash(viewerKey), bindingHash: null })
        this.revoke(scene, 'viewer')
        client.send({ type: 'rotated', viewerKey })
        return
      }
      case 'revoke':
        if (message.role === 'viewer') {
          this.persist(scene, { ...saved, viewerHash: null, bindingHash: null })
        }
        this.revoke(scene, message.role)
        return
      case 'delete':
        this.store.remove(saved.id)
        this.scenes.delete(saved.id)
        this.events?.remove(saved.id)
        this.reject(client, 'revoked')
        this.revoke(scene, 'phone')
        this.revoke(scene, 'viewer')
        return
      default:
        this.reject(client, 'denied')
    }
  }

  private previewAllowed(scene: Scene, now: number) {
    return scene.source?.source === 'phone' && !!scene.owner && !!scene.phone &&
      (this.members.get(scene.owner)?.previewUntil ?? 0) > now &&
      (this.members.get(scene.phone)?.previewUntil ?? 0) > now
  }

  // Отдельное согласование для панели. Перезапуск превью не изменяет
  // сессию OBS, доступ к смартфону или подтверждение отправки вырезов.
  private preview(member: Membership, client: Client, message: PreviewRequest) {
    const { scene, role } = member
    if (role === 'viewer') {
      this.reject(client, 'denied')
      return
    }
    if (!scene.source) return

    const now = this.now()
    if (message.type === 'previewPulse') {
      client.send(message)
      if (member.previewUntil === undefined) return
      member.previewUntil = now + leaseMs
    } else if (message.type === 'previewEnable') {
      member.previewUntil = now + leaseMs
    }

    if (!this.previewAllowed(scene, now)) return

    if (message.type !== 'previewSignal') {
      if (scene.preview && message.type !== 'previewRetry') return

      newPreview(scene)
      return
    }

    const handshake = scene.preview
    if (!handshake || handshake.id !== message.session) return

    const { type } = message.description
    if (handshake.next !== type || (role === 'phone') !== (type === 'offer')) {
      this.reject(client, 'invalid')
      return
    }
    handshake.next = type === 'offer' ? 'answer' : null
    const other = role === 'phone' ? scene.owner : scene.phone
    other!.send(message)
  }

  private route(scene: Scene, client: Client, role: Peer, message: Exclude<Action, PreviewRequest>) {
    if (message.type === 'retry') {
      newPair(scene, this.now())
      return
    }
    if (!('session' in message)) {
      this.reject(client, 'denied')
      return
    }

    const pair = scene.pair
    if (!pair || pair.id !== message.session) return

    if (message.type === 'lease') {
      pair.until[role] = this.now() + leaseMs
      client.send({ type: 'lease', session: pair.id, nonce: message.nonce })
    } else if (message.type === 'status') {
      if (role !== 'phone' && message.camera !== undefined) {
        this.reject(client, 'denied')
        return
      }

      const camera = message.connected ? message.camera ?? pair.camera : 'off'
      if (pair.connected[role] === message.connected && pair.camera === camera) return

      pair.connected[role] = message.connected
      pair.camera = camera
      report(scene)
    } else {
      const { type } = message.description
      if (type !== pair.next || (role === 'phone') !== (type === 'offer')) {
        this.reject(client, 'invalid')
        return
      }

      pair.next = type === 'offer' ? 'answer' : null
      const other = role === 'phone' ? scene.viewer : scene.phone
      other!.send(message)
    }
  }
}
