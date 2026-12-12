import type { FacePose } from '../../src/core/face'
import { lifetime } from '../../src/core/frames'
import { unpackFragments, type Stamp, tileWidth, tileHeight } from '../shared/fragments'

type Frame = {
  stamp: Stamp
  expires: number
  pose?: FacePose
  data?: Uint8Array<ArrayBuffer>
  timer?: ReturnType<typeof setTimeout>
}

function decodeWebP(data: Uint8Array<ArrayBuffer>) {
  return createImageBitmap(new Blob([data], { type: 'image/webp' }))
}

// За 300 мс при 15 кадрах в секунду успевают прийти максимум пять поз.
const capacity = 5
// Один вывод на страницу. Лимит сохраняется при смене пары и поколения.
let pendingDecodes = 0

export class FragmentReceiver {
  private closed = false
  private lastPose = 0
  private lastPair = 0
  private lastDrawn = 0
  private waiting = new Map<number, Frame>()
  private decoding = new Set<Frame>()
  private visible?: ReturnType<typeof setTimeout>

  constructor(
    private readonly session: string,
    private readonly generation: number,
    private readonly draw: (pose: FacePose, image: ImageBitmap, expires: number, data: Uint8Array<ArrayBuffer>) => void,
    private readonly clear: () => void,
    private readonly now = () => performance.now(),
    private readonly decode = decodeWebP,
  ) {}

  private accepts(stamp: Stamp) {
    return !this.closed && stamp.session === this.session &&
      stamp.generation === this.generation && stamp.seq > this.lastPair
  }

  pose(stamp: Stamp, pose: FacePose, expires: number) {
    if (!this.accepts(stamp) || stamp.seq <= this.lastPose) return

    this.lastPose = stamp.seq
    const early = this.take(stamp.seq)
    const now = this.now()
    if (!Number.isFinite(expires) || expires <= now || expires - now > lifetime) return

    const frame = { stamp, pose, expires }
    if (early?.data && early.stamp.capturedAt === stamp.capturedAt && early.expires > now) {
      this.match(frame, early.data)
    } else {
      this.wait(frame)
    }
  }

  receive(packet: ArrayBuffer) {
    if (this.closed) return

    const fragment = unpackFragments(packet)
    if (!fragment || !this.accepts(fragment.stamp)) return

    const { stamp, data } = fragment
    const frame = this.waiting.get(stamp.seq)
    if (frame?.pose && frame.stamp.capturedAt === stamp.capturedAt) {
      this.match(frame, data)
    } else if (!frame && stamp.seq > this.lastPose) {
      // Срок ожидания позы не даёт разрешения на показ. Его задаёт только
      // числовой канал после пересчёта времени съёмки в часы получателя.
      this.wait({ stamp, data, expires: this.now() + lifetime })
    }
  }

  private wait(frame: Frame) {
    if (this.waiting.size >= capacity) {
      this.take(Math.min(...this.waiting.keys()))
    }

    const seq = frame.stamp.seq
    this.waiting.set(seq, frame)
    frame.timer = setTimeout(() => this.take(seq), Math.ceil(frame.expires - this.now()))
  }

  private take(seq: number) {
    const frame = this.waiting.get(seq)
    clearTimeout(frame?.timer)
    this.waiting.delete(seq)

    return frame
  }

  private match(frame: Frame, data: Uint8Array<ArrayBuffer>) {
    const left = frame.expires - this.now()
    if (left <= 0) return

    this.lastPair = frame.stamp.seq
    for (const seq of this.waiting.keys()) {
      if (seq <= this.lastPair) {
        this.take(seq)
      }
    }

    // createImageBitmap нельзя отменить. Просрочка запрещает показ,
    // но освобождаем слот только при фактическом завершении операции.
    if (pendingDecodes >= 2) return

    pendingDecodes++
    this.decoding.add(frame)
    this.render(frame, data)
  }

  private async render(frame: Frame, data: Uint8Array<ArrayBuffer>) {
    let image: ImageBitmap | undefined
    try {
      image = await this.decode(data)
      const left = frame.expires - this.now()
      if (!this.decoding.has(frame) || frame.stamp.seq <= this.lastDrawn || left <= 0 ||
          image.width !== tileWidth * 3 || image.height !== tileHeight || !frame.pose) return

      // Если декодирование дольше межкадрового интервала, новая пара уже
      // может быть в работе. Запрещаем откат только от показанного кадра.
      this.lastDrawn = frame.stamp.seq
      clearTimeout(this.visible)
      this.visible = setTimeout(() => this.hide(), Math.floor(left))
      this.draw(frame.pose, image, frame.expires, data)
    } catch {
      // При ошибке отрисовки мог остаться частично обновлённый холст.
      // Сбой декодирования не затрагивает предыдущую вставку и её таймер.
      if (frame.stamp.seq === this.lastDrawn) {
        this.hide()
      }
    } finally {
      pendingDecodes--
      this.decoding.delete(frame)
      image?.close()
    }
  }

  private hide() {
    if (this.visible === undefined) return

    clearTimeout(this.visible)
    this.visible = undefined
    this.clear()
  }

  reset() {
    for (const frame of this.waiting.values()) {
      clearTimeout(frame.timer)
    }
    this.waiting.clear()
    this.decoding.clear()
    this.hide()
  }

  close() {
    this.closed = true
    this.reset()
  }
}
