import { constraintsFor, defaultDevices, type DeviceSettings } from './devices'

export type Mode = 'voice' | 'avatar' | 'cutout'
export type Source = 'demo' | 'requesting' | 'microphone' | 'camera' | 'stopped'

export type SessionView = Readonly<{
  mode: Mode
  source: Source
  error: string
  revision: number
}>

type Driver = {
  ready: Promise<void>
  close(): void
}

type Ports = {
  request(constraints: MediaStreamConstraints): Promise<MediaStream>
  open(mode: Mode, stream: MediaStream, fail: (reason: Error) => void): Driver
  change(view: SessionView, keepCamera: boolean): void
}

type Capture = {
  stream?: MediaStream
  driver?: Driver
  ended: () => void
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.stop()
  }
}

function failureMessage(reason: unknown, audio: boolean, granted: boolean) {
  const name = reason instanceof Error ? reason.name : ''
  const device = audio ? 'микрофон' : 'камера'
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Доступ запрещён. Разрешите ' + (audio ? 'микрофон' : 'камеру') + ' в браузере или выберите «Демо».'
  }
  if (name === 'OverconstrainedError') {
    return audio
      ? 'Выбранный микрофон недоступен. Выберите другой микрофон или «Демо».'
      : 'Выбранная камера или разрешение недоступны. Выберите другую камеру, разрешение или «Демо».'
  }
  if (['NotFoundError', 'DevicesNotFoundError', 'NotReadableError'].includes(name)) {
    return 'Устройство не найдено или занято. Проверьте подключение и повторите попытку.'
  }
  if (granted && !audio) {
    return 'Не удалось запустить камеру или распознавание лица. Повторите попытку или выберите «Демо».'
  }

  return 'Недоступен захват (' + device + '). Повторите попытку или выберите «Демо».'
}

export class CaptureSession {
  private capture?: Capture
  private state: SessionView = { mode: 'voice', source: 'demo', error: '', revision: 0 }

  constructor(private readonly ports: Ports) {}

  get view() {
    return this.state
  }

  private set(mode: Mode, source: Source, error = '', keepCamera = false) {
    this.state = { mode, source, error, revision: this.state.revision + 1 }
    this.ports.change(this.state, keepCamera)
  }

  private release() {
    const current = this.capture
    if (!current) return

    // Сначала отзываем владение. Обработчики старого драйвера уже не могут управлять сценой.
    this.capture = undefined
    if (current.stream) {
      for (const track of current.stream.getTracks()) {
        track.removeEventListener('ended', current.ended)
      }

      stopTracks(current.stream)
    }
    current.driver?.close()
  }

  stop() {
    this.release()
    this.set(this.state.mode, 'stopped')
  }

  demo() {
    this.release()
    this.set(this.state.mode, 'demo')
  }

  switchMode(mode: Mode) {
    if (mode === this.state.mode) return

    const { source } = this.state
    if (source === 'camera' && mode !== 'voice') {
      this.set(mode, source, '', true)
      return
    }

    this.release()
    this.set(mode, source === 'demo' ? 'demo' : 'stopped')
  }

  async start(devices: DeviceSettings = defaultDevices()) {
    const { source, mode } = this.state
    if (source === 'requesting' || source === 'camera' || source === 'microphone') return

    const audio = mode === 'voice'
    const fail = (reason: unknown) => {
      if (this.capture !== owner) return

      this.release()
      this.set(this.state.mode, 'stopped', failureMessage(reason, audio, !!owner.stream))
    }
    const owner: Capture = {
      ended: () => {
        if (this.capture !== owner) return

        this.release()
        this.set(this.state.mode, 'stopped', 'Устройство отключено. Подключите его снова или выберите «Демо».')
      },
    }
    this.capture = owner
    this.set(mode, 'requesting')

    try {
      const stream = await this.ports.request(constraintsFor(mode, devices))

      if (this.capture !== owner) {
        stopTracks(stream)
        return
      }

      owner.stream = stream
      const tracks = audio ? stream.getAudioTracks() : stream.getVideoTracks()
      if (!tracks.length || tracks.some(track => track.readyState !== 'live')) {
        owner.ended()
        return
      }
      for (const track of tracks) {
        track.addEventListener('ended', owner.ended)
      }

      const driver = this.ports.open(mode, stream, fail)
      if (this.capture !== owner) {
        driver.close()
        driver.ready.catch(() => {})
        return
      }

      owner.driver = driver
      await driver.ready
      if (this.capture === owner) {
        this.set(mode, audio ? 'microphone' : 'camera')
      }
    } catch (reason) {
      fail(reason)
    }
  }
}
