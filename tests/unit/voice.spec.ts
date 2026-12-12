import { afterEach, describe, expect, it, vi } from 'vitest'
import { rms, VoiceAnimator } from '../../src/core/voice'
import { createMicrophone } from '../../src/media/microphone'

const settings = { threshold: -45, sensitivity: 65 }
const silence = new Float32Array(512)

// Целое число периодов синусоиды с заданным среднеквадратичным уровнем.
function tone(db: number) {
  const peak = Math.SQRT2 * 10 ** (db / 20)
  return Float32Array.from(silence, (_, i) => peak * Math.sin(i * Math.PI / 32))
}

describe('Voice', () => {
  it('измеряет RMS с учётом обеих полуволн и отсутствия данных', () => {
    expect(rms(new Float32Array())).toBe(0)
    expect(rms(new Float32Array([NaN]))).toBe(0)
    expect(rms(silence)).toBe(0)
    expect(rms(tone(-20))).toBeCloseTo(0.1, 6)
    expect(rms(new Float32Array([-1, 1]))).toBe(1)
  })

  it('фильтрует шум, различает речь разной громкости и плавно закрывает рот', () => {
    const voice = new VoiceAnimator()
    const sample = (db: number, time: number) => voice.step(tone(db), time, settings)

    expect(voice.step(silence, 0, settings)).toMatchObject({ jaw: 0, shake: 0, level: 0 })
    expect(sample(-46, 33).jaw).toBe(0)
    const start = sample(-35, 66)
    const quiet = sample(-35, 166)
    const loud = sample(-16, 266)
    expect(start.jaw).toBeGreaterThan(0)
    expect(quiet.jaw).toBeGreaterThan(start.jaw)
    expect(loud.jaw).toBeGreaterThan(quiet.jaw)
    expect(loud.level).toBeGreaterThan(quiet.level)
    expect(sample(-16, 466).shake).toBe(0)

    const fading = voice.step(silence, 499, settings)
    expect(fading.jaw).toBeGreaterThan(0)
    expect(fading.jaw).toBeLessThan(loud.jaw)
    expect(voice.step(silence, 999, settings).jaw).toBe(0)
  })

  it('порог меняет отсечение, чувствительность меняет амплитуду, индикатор показывает исходный сигнал', () => {
    const sample = (threshold: number, sensitivity: number) =>
      new VoiceAnimator().step(tone(-29), 0, { threshold, sensitivity })

    const quiet = sample(-45, 20)
    const loud = sample(-45, 100)
    const gated = sample(-27, 100)
    expect(gated.jaw).toBe(0)
    expect(quiet.jaw).toBeGreaterThan(0)
    expect(loud.jaw).toBeGreaterThan(quiet.jaw)
    expect(gated.level).toBe(loud.level)
    expect(quiet.level).toBe(loud.level)
  })

  it('не реагирует на одиночный пик или пропуск кадров как на крик', () => {
    const voice = new VoiceAnimator()
    const shout = tone(-6)
    expect(voice.step(shout, 0, settings).shake).toBe(0)
    voice.step(silence, 80, settings)
    expect(voice.step(shout, 150, settings).shake).toBe(0)
    expect(voice.step(shout, 950, settings).shake).toBe(0)
  })

  it('сохраняет скорость открытия при изменении частоты отрисовки', () => {
    function after100ms(step: number) {
      const voice = new VoiceAnimator()
      voice.step(silence, 0, settings)
      const samples = tone(-16)
      for (let t = step; t < 100; t += step) {
        voice.step(samples, t, settings)
      }

      return voice.step(samples, 100, settings).jaw
    }

    expect(after100ms(10)).toBeCloseTo(after100ms(50), 6)
  })

  it('вздрагивает на устойчивом крике, затем выдерживает паузу и сбрасывает состояние при обрыве', () => {
    const voice = new VoiceAnimator()
    const shout = tone(-5)
    const reactions = Array.from({ length: 46 }, (_, i) => voice.step(shout, i * 33, settings).shake)
    expect(reactions.slice(0, 4).every(v => v === 0)).toBe(true)
    expect(reactions[4]).toBeGreaterThan(0.9)
    expect(reactions[7]).toBeGreaterThan(0)
    expect(reactions[7]).toBeLessThan(reactions[4]!)
    expect(reactions.slice(10, 40).every(v => v === 0)).toBe(true)
    expect(reactions.slice(40).some(v => v > 0)).toBe(true)

    voice.reset()
    expect(voice.step(silence, 1520, settings)).toEqual({ jaw: 0, level: 0, shake: 0, blink: 0, speech: 0, shout: 0 })
  })

  it('передаёт уровень речи и отдельно удержание крика вместо разовых пиков', () => {
    const voice = new VoiceAnimator()
    const sample = (db: number, time: number) => voice.step(tone(db), time, settings)
    expect(sample(-46, 0).speech).toBe(0)
    expect(sample(-25, 30).speech).toBeGreaterThan(0.2)
    expect(sample(-7, 60).shout).toBe(0)
    expect(sample(-7, 179).shout).toBe(0)
    expect(sample(-7, 180).shout).toBe(1)
    expect(sample(-7, 400).shout).toBe(1)
    expect(sample(-20, 433).shout).toBe(0)
    expect(sample(-7, 466).shout).toBe(0)
    expect(sample(-7, 906).shout).toBe(0)
  })

  it('автоматически моргает и обрабатывает демосигнал тем же путём с одним буфером', () => {
    const voice = new VoiceAnimator()
    const buffer = voice.demo(0)
    const frames = Array.from({ length: 300 }, (_, i) => {
      const time = i * 1000 / 30
      expect(voice.demo(time)).toBe(buffer)
      return voice.step(buffer, time, settings)
    })

    expect(frames.some(f => f.blink === 1)).toBe(true)
    expect(frames.some(f => f.jaw === 0)).toBe(true)
    expect(frames.some(f => f.shake > 0)).toBe(true)
    expect(frames.filter(f => f.jaw > 0.45 && f.jaw < 0.9).length).toBeGreaterThan(150)
    expect(frames.every(f => Object.values(f).every(v => v >= 0 && v <= 1))).toBe(true)
  })
})

function fakeAudio() {
  const source = { connect: vi.fn(), disconnect: vi.fn() }
  const analyser = {
    fftSize: 0,
    disconnect: vi.fn(),
    getFloatTimeDomainData: vi.fn((samples: Float32Array) => samples.fill(0.25)),
  }
  const context = {
    state: 'running',
    createMediaStreamSource: vi.fn(() => source),
    createAnalyser: vi.fn(() => analyser),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  }
  vi.stubGlobal('AudioContext', class {
    constructor() {
      return context
    }
  })
  const track = { readyState: 'live', muted: false, stop: vi.fn() }
  const stream = { getAudioTracks: () => [track] } as unknown as MediaStream
  return { context, source, analyser, track, stream }
}

describe('Web Audio без физических устройств', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('подключает только анализатор, освобождает граф однократно и оставляет дорожку контроллеру', async () => {
    const { source, analyser, context, track, stream } = fakeAudio()
    const input = createMicrophone(stream)
    await input.ready
    expect(context.createMediaStreamSource).toHaveBeenCalledWith(stream)
    expect(source.connect).toHaveBeenCalledExactlyOnceWith(analyser)
    const buffer = input.read()
    expect(buffer.length).toBe(analyser.fftSize)
    expect(input.read()).toBe(buffer)
    expect(rms(buffer)).toBe(0.25)

    input.close()
    input.close()
    expect(source.disconnect).toHaveBeenCalledOnce()
    expect(analyser.disconnect).toHaveBeenCalledOnce()
    expect(context.close).toHaveBeenCalledOnce()
    expect(track.stop).not.toHaveBeenCalled()
    expect(rms(buffer)).toBe(0)
    expect(rms(input.read())).toBe(0)
  })

  it('не залипает на прошлом сигнале при потере входа или остановке контекста', async () => {
    const { context, track, stream } = fakeAudio()
    const input = createMicrophone(stream)
    await input.ready
    expect(rms(input.read())).toBe(0.25)
    track.muted = true
    expect(rms(input.read())).toBe(0)
    track.muted = false
    context.state = 'suspended'
    expect(rms(input.read())).toBe(0)
    context.state = 'running'
    expect(rms(input.read())).toBe(0.25)
    track.readyState = 'ended'
    expect(rms(input.read())).toBe(0)
    input.close()
  })

  it('освобождает контекст, если источник не удалось создать', () => {
    const { context, stream } = fakeAudio()
    context.createMediaStreamSource.mockImplementation(() => { throw new Error('Нет дорожки') })
    expect(() => createMicrophone(stream)).toThrow('Нет дорожки')
    expect(context.close).toHaveBeenCalledOnce()
  })

  it('пробуждает контекст и передаёт ошибку возобновления контроллеру', async () => {
    const { context, stream } = fakeAudio()
    context.state = 'suspended'
    context.resume.mockRejectedValue(new Error('Контекст приостановлен'))
    const input = createMicrophone(stream)
    await expect(input.ready).rejects.toThrow('Контекст приостановлен')
    expect(context.close).toHaveBeenCalledOnce()
    input.close()
    expect(context.close).toHaveBeenCalledOnce()
  })
})
