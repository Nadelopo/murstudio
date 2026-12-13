import type { FacePose } from '../../src/core/face'
import { lifetime } from '../../src/core/frames'
import { isFacePose, poseNumbers, type PoseVersion } from '../../src/obs/protocol'
import { idPattern, leaseMs, pingMs } from './protocol'
import type { Stamp } from './fragments'

type Send = (text: string) => boolean
export type TrackingLoss = 'idle' | 'lost'
type Header = {
  v: PoseVersion
  session: string
  seq: number
}
type Message = Header & (
  | {
    kind: 'ping'
    sentAt: number
    generation?: number
    webp?: boolean
  }
  | {
    kind: 'pong'
    sentAt: number
    through: number
  }
  | {
    kind: 'pose'
    generation?: number
    capturedAt: number
    pose: FacePose
  }
  | {
    kind: 'wink' | TrackingLoss
    capturedAt: number
  }
)

const clock = () => performance.now()
const winkPose: FacePose = {
  x: 0, y: 0, roll: 0, blinkLeft: 1, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function within(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && value >= min && value <= max
}

function time(value: unknown): value is number {
  return within(value, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)
}

function parse(raw: string, session: string): Message | null {
  if (typeof raw !== 'string' || raw.length > 1024 || !idPattern.test(session)) {
    return null
  }

  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }

  if (!isRecord(value) || (value.v !== 1 && value.v !== 2) || value.session !== session ||
      typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq <= 0) {
    return null
  }

  const count = Object.keys(value).length
  const generation = typeof value.generation === 'number' && Number.isSafeInteger(value.generation) && value.generation > 0
  switch (value.kind) {
    case 'ping':
      return (count === 5 || (count === 7 && generation && typeof value.webp === 'boolean')) &&
        time(value.sentAt) ? value as Message : null
    case 'pong':
      return count === 6 && time(value.sentAt) && typeof value.through === 'number' &&
        Number.isSafeInteger(value.through) && value.through >= 0 ? value as Message : null
    case 'pose':
      return (count === 6 || (count === 7 && generation)) &&
        time(value.capturedAt) && isFacePose(value.pose, value.v) ? value as Message : null
    case 'wink':
    case 'idle':
    case 'lost':
      return value.v === 1 && count === 5 && time(value.capturedAt) ? value as Message : null
    default:
      return null
  }
}

export class MotionSender {
  private seq = 0
  private version: PoseVersion = 1
  private lastPing = 0
  private lastCapture = -Infinity
  private pendingWink?: number

  constructor(
    private readonly session: string,
    private readonly send: Send,
    private readonly now: () => number = clock,
  ) {}

  receive(raw: string) {
    const ping = parse(raw, this.session)
    if (ping?.kind !== 'ping' || ping.seq <= this.lastPing) return

    // Упорядоченный DataChannel доставит этот ответ перед последующим движением.
    const sentAt = this.now()
    const sent = this.send(JSON.stringify({
      v: ping.v, session: this.session, kind: 'pong', seq: ping.seq, sentAt, through: this.seq,
    }))
    if (!sent) return

    this.lastPing = ping.seq
    this.version = ping.v
    const requested = this.pendingWink
    this.pendingWink = undefined
    if (requested !== undefined && sentAt - requested < lifetime) {
      this.sendWink(requested)
    }
    return ping
  }

  pose(pose: FacePose, capturedAt: number, generation?: number): Stamp | undefined {
    const now = this.now()
    if (!this.lastPing || !time(capturedAt) || capturedAt <= this.lastCapture ||
        capturedAt > now || now - capturedAt >= lifetime) return
    if (generation !== undefined && (!Number.isSafeInteger(generation) || generation <= 0)) return

    const numbers = poseNumbers(pose, this.version)
    if (!isFacePose(numbers, this.version)) return

    this.lastCapture = capturedAt
    const sent = this.send(JSON.stringify({
      v: this.version, session: this.session, kind: 'pose', seq: ++this.seq, capturedAt, pose: numbers, generation,
    }))
    if (sent && generation !== undefined) {
      return { session: this.session, seq: this.seq, capturedAt, generation }
    }
  }

  lost(kind: TrackingLoss = 'lost') {
    this.pendingWink = undefined
    if (!idPattern.test(this.session)) return

    this.lastCapture = this.now()
    this.send(JSON.stringify({
      v: 1, session: this.session, kind, seq: ++this.seq, capturedAt: this.lastCapture,
    }))
  }

  wink() {
    if (!idPattern.test(this.session)) {
      return false
    }

    const capturedAt = this.now()
    if (!this.lastPing) {
      this.pendingWink = capturedAt
      return true
    }

    return this.sendWink(capturedAt)
  }

  private sendWink(capturedAt: number) {
    return this.send(JSON.stringify({
      v: 1, session: this.session, kind: 'wink', seq: ++this.seq, capturedAt,
    }))
  }
}

type Sync = {
  local: number
  remote: number
  version: PoseVersion
}

type Request = {
  sentAt: number
  versions: Set<PoseVersion>
}

export class MotionReceiver {
  private active = false
  private closed = false
  private lastSeq = 0
  private lastCapture = -Infinity
  private firstCapture = -Infinity
  private afterReset = false
  private issued = 0
  private requests = new Map<number, Request>()
  private sync?: Sync
  private extended = false
  private generation?: number
  private webp?: boolean
  private pingTimer?: ReturnType<typeof setTimeout>
  private paintTimer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly session: string,
    private readonly send: Send,
    private readonly paint: (pose: FacePose, expires: number, stamp?: Stamp) => void,
    private readonly clear: (reason?: 'idle') => void,
    private readonly now: () => number = clock,
  ) {}

  start(extended = false) {
    if (this.active || this.closed || !idPattern.test(this.session)) return

    this.active = true
    this.extended = extended
    this.ping()
  }

  configure(generation?: number, webp?: boolean) {
    if (this.closed || (this.generation === generation && this.webp === webp)) return

    this.generation = generation
    this.webp = webp
    if (this.active) {
      this.reset()
    }
  }

  private ping() {
    const sentAt = this.now()
    const seq = ++this.issued
    for (const [id, request] of this.requests) {
      if (sentAt - request.sentAt >= lifetime) {
        this.requests.delete(id)
      }
    }

    // Вторая сторона может ещё ждать разрешение сервиса при открытии канала.
    const versions = new Set<PoseVersion>()
    this.requests.set(seq, { sentAt, versions })
    this.pingTimer = setTimeout(() => this.ping(), this.sync ? pingMs : 125)
    const support = this.webp === undefined ? {} : { generation: this.generation, webp: this.webp }
    // Упорядоченный канал. Тот же номер позволяет старому телефону
    // пропустить v2 и сразу ответить на v1, а новому — игнорировать дубль.
    const offer = (v: PoseVersion) => {
      versions.add(v)
      if (!this.send(JSON.stringify({ v, session: this.session, kind: 'ping', seq, sentAt, ...support }))) {
        versions.delete(v)
      }
    }
    const version = this.sync?.version ?? (this.extended ? 2 : 1)
    offer(version)
    if (version === 2 && !this.sync && this.requests.has(seq)) {
      offer(1)
    }
    if (!versions.size) {
      this.requests.delete(seq)
    }
  }

  private synchronize(pong: Extract<Message, { kind: 'pong' }>) {
    const request = this.requests.get(pong.seq)
    if (!request?.versions.has(pong.v)) return

    const local = request.sentAt
    const rtt = this.now() - local
    if (rtt < 0 || rtt >= lifetime || (this.sync && pong.sentAt < this.sync.remote)) return

    // through исключает кадры до нового рукопожатия, даже при округлении часов.
    this.lastSeq = Math.max(this.lastSeq, pong.through)
    if (!this.sync) {
      // Замер мог начаться до reset(), а обработка на телефоне закончиться после него.
      this.firstCapture = pong.sentAt
    }
    this.sync = { local, remote: pong.sentAt, version: pong.v }
    for (const seq of this.requests.keys()) {
      if (seq <= pong.seq) {
        this.requests.delete(seq)
      }
    }
    clearTimeout(this.pingTimer)
    this.pingTimer = setTimeout(() => this.ping(), pingMs)
  }

  receive(raw: string) {
    if (!this.active) return

    const event = parse(raw, this.session)
    if (!event || event.kind === 'ping') return
    if (event.kind === 'pong') {
      this.synchronize(event)
      return
    }

    if (event.seq <= this.lastSeq || !this.sync) return
    if (event.kind === 'pose' && (event.v !== this.sync.version || event.generation !== this.generation)) return
    const now = this.now()
    // Телефон ответил не раньше отправки ping. Берём самый ранний возможный
    // момент измерения в часах OBS, без допущения о симметрии сети.
    const earliest = this.sync.local + (event.capturedAt - this.sync.remote)
    const age = now - earliest
    // До самой первой синхронизации можно нажать кнопку. Время клика при
    // этом не сдвигается. После возврата вкладки не принимаем старые кадры,
    // включая измерение в том же кванте часов, что и сброс.
    const earlyClick = event.kind === 'wink' && !this.afterReset
    if (age < 0 || age >= lifetime || now - this.sync.local >= leaseMs ||
        (!earlyClick && event.capturedAt < this.firstCapture) ||
        (this.afterReset && event.kind === 'pose' && event.capturedAt === this.firstCapture) ||
        event.capturedAt < this.lastCapture ||
        (event.kind === 'pose' && event.capturedAt === this.lastCapture)) return

    this.lastSeq = event.seq
    this.lastCapture = event.capturedAt
    clearTimeout(this.paintTimer)
    if (event.kind === 'idle') {
      this.clear('idle')
      return
    }
    if (event.kind === 'lost') {
      this.clear()
      return
    }

    const left = Math.floor(lifetime - age)
    const duration = event.kind === 'wink' ? Math.min(220, left) : left
    this.paintTimer = setTimeout(this.clear, duration)
    if (event.kind === 'pose' && event.generation !== undefined) {
      const { generation, seq, session, capturedAt } = event
      this.paint(event.pose, now + duration, { generation, seq, session, capturedAt })
    } else {
      this.paint(event.kind === 'pose' ? event.pose : winkPose, now + duration)
    }
  }

  private invalidate() {
    clearTimeout(this.pingTimer)
    clearTimeout(this.paintTimer)
    this.requests.clear()
    this.sync = undefined
    this.clear()
  }

  reset(extended = this.extended) {
    if (this.closed) return

    this.afterReset = true
    this.extended = extended
    this.invalidate()
    if (this.active) {
      this.ping()
    }
  }

  close() {
    if (this.closed) return

    this.active = false
    this.closed = true
    this.invalidate()
  }
}
