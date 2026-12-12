import { describe, expect, it } from 'vitest'
import { maxPacket, packFragments, unpackFragments } from '../../web/shared/fragments'

const stamp = { session: 'Aa-3_'.repeat(4) + '09', generation: 1, seq: Number.MAX_SAFE_INTEGER, capturedAt: -2.25 }

function le32(value: number) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(value)
  return bytes
}

function chunk(name: string, value: number[]) {
  return Buffer.concat([Buffer.from(name), le32(value.length), Buffer.from(value), Buffer.alloc(value.length % 2)])
}

function webp(...chunks: Buffer[]) {
  const content = Buffer.concat([Buffer.from('WEBP'), ...chunks])
  return new Uint8Array(Buffer.concat([Buffer.from('RIFF'), le32(content.length), content])).buffer
}

// Only the container and codec headers are exercised here. Browser tests cover actual pixels.
const canvas = chunk('VP8X', [0x10, 0, 0, 0, 223, 1, 0, 111, 0, 0])
const alpha = chunk('ALPH', [1, 4, 8])
const frame = chunk('VP8 ', [0x30, 0, 0, 0x9d, 1, 0x2a, 224, 1, 112, 0, 2, 0])
const lossy = webp(canvas, alpha, frame)
const lossless = webp(chunk('VP8L', [0x2f, ...le32(479 | (111 << 14) | (1 << 28)), 0]))

function reject(data: ArrayBuffer) {
  expect(packFragments(stamp, data)).toBeNull()
  const header = packFragments(stamp, lossy)!.slice(0, 48)
  const forged = new Uint8Array(48 + data.byteLength)
  forged.set(new Uint8Array(header))
  forged.set(new Uint8Array(data), 48)
  expect(unpackFragments(forged.buffer)).toBeNull()
}

describe('Двоичные фрагменты лица', () => {
  it('удаляет локальный цветовой профиль до отправки и отклоняет его в сети', () => {
    const extended = Buffer.from(canvas)
    extended[8] = 0x30
    const original = webp(extended, chunk('ICCP', [1, 2, 3]), alpha, frame)
    const packed = packFragments(stamp, original)!
    expect(unpackFragments(packed)?.data).toEqual(new Uint8Array(lossy))
    const tampered = Uint8Array.from([...new Uint8Array(packed, 0, 48), ...new Uint8Array(original)])
    expect(unpackFragments(tampered.buffer)).toBeNull()
  })

  it('сохраняет время и счётчики без округления, возвращает вид на те же байты', () => {
    for (const data of [lossy, lossless]) {
      const packet = packFragments(stamp, data)!
      const decoded = unpackFragments(packet)!
      expect(decoded.stamp).toEqual(stamp)
      expect(decoded.data.buffer).toBe(packet)
      expect(decoded.data).toEqual(new Uint8Array(data))
    }
  })

  it('учитывает заголовок в лимите 48 КиБ', () => {
    const fill = (length: number) => webp(canvas, chunk('ALPH', [1, ...Array(length).fill(0)]), frame)
    const remaining = maxPacket - 48 - fill(1).byteLength
    const packet = packFragments(stamp, fill(remaining + 1))!
    expect(packet.byteLength).toBe(48 * 1024)
    expect(unpackFragments(packet)?.data.byteLength).toBe(maxPacket - 48)
    reject(fill(remaining + 3))
  })

  it('проверяет версию, сеанс, порядок и время в обоих направлениях', () => {
    for (const session of ['', stamp.session + 'x', '.'.repeat(22)]) {
      expect(packFragments({ ...stamp, session }, lossy)).toBeNull()
    }

    for (const index of [0, 1, 2, 23]) {
      const packet = packFragments(stamp, lossy)!
      new DataView(packet).setUint8(index, 255)
      expect(unpackFragments(packet)).toBeNull()
    }

    for (const [index, key] of ['generation', 'seq', 'capturedAt'].entries()) {
      const invalid = [NaN, Infinity, -Infinity, 2 ** 53, -(2 ** 53)]
      if (key !== 'capturedAt') {
        invalid.push(0, -1, 1.5)
      }

      for (const value of invalid) {
        expect(packFragments({ ...stamp, [key]: value }, lossy)).toBeNull()
        const packet = packFragments(stamp, lossy)!
        new DataView(packet).setFloat64(24 + index * 8, value, true)
        expect(unpackFragments(packet)).toBeNull()
      }
    }
  })

  it('отбрасывает обрезанные пакеты и неверные длины блоков без исключений', () => {
    for (const data of [lossy, lossless]) {
      const packet = packFragments(stamp, data)!
      for (let i = 0; i < packet.byteLength; i++) {
        expect(unpackFragments(packet.slice(0, i))).toBeNull()
      }

      for (let i = 12; i < data.byteLength; i++) {
        const partial = data.slice(0, i)
        new DataView(partial).setUint32(4, i - 8, true)
        reject(partial)
      }
    }
  })

  it('не принимает непрозрачный кадр, посторонние блоки, анимацию и дубликаты', () => {
    reject(webp(frame))
    reject(webp(canvas, frame))
    reject(webp(canvas, alpha, alpha, frame))
    reject(webp(canvas, alpha, frame, frame))
    reject(webp(canvas, chunk('ANIM', [1, 0]), alpha, frame))
    reject(webp(canvas, alpha, frame, chunk('EXIF', [1, 0])))
    reject(webp(canvas, frame, alpha))
  })

  it('проверяет флаги, отступы, размеры холста и самого кадра VP8 и VP8L', () => {
    for (const [index, value] of [
      [0, 0], [4, 0], [8, 0], [16, 255], [20, 0], [20, 18], [21, 1], [24, 0], [27, 0],
      [34, 255], [38, 0], [38, 2], [38, 33], [38, 65], [41, 1],
      [46, 255], [50, 0x31], [50, 0x10], [50, 0xff], [53, 0], [56, 0], [58, 0],
    ]) {
      const data = lossy.slice(0)
      new Uint8Array(data)[index] = value
      reject(data)
    }

    for (const [index, value] of [[20, 0], [21, 0], [23, 0], [24, 0], [24, 0x30]]) {
      const data = lossless.slice(0)
      new Uint8Array(data)[index] = value
      reject(data)
    }
  })
})
