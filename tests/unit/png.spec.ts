import { crc32, deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validatePng } from '../../server/png'
import { loadPng } from '../../src/art/loadPng'
import { inspectPng, maxPngBytes, pngPrefix, pngRows } from '../../src/art/png'

const signature = Buffer.from('89504e470d0a1a0a', 'hex')

function number(value: number) {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value)
  return buffer
}

function block(type: string, value: Uint8Array = Buffer.alloc(0)) {
  const body = Buffer.concat([Buffer.from(type), value])
  return Buffer.concat([number(value.length), body, number(crc32(body))])
}

function header(width = 1, height = 1, color = 6, depth = 8, interlace = 0) {
  return block('IHDR', Buffer.concat([number(width), number(height), Buffer.from([depth, color, 0, 0, interlace])]))
}

const end = block('IEND')
const pixel = Buffer.from([0, 255, 0, 0, 127])
const image = block('IDAT', deflateSync(pixel))
const png = Buffer.concat([signature, header(), image, end])

function uri(data: Buffer) {
  return pngPrefix + data.toString('base64')
}

function file(data: Buffer) {
  return new File([new Uint8Array(data)], 'hero.png', { type: 'image/png' })
}

describe('PNG на входе в студию', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('проверяет вес до первого чтения', async () => {
    const read = vi.fn()
    const large = { size: maxPngBytes + 1, arrayBuffer: read } as unknown as File
    await expect(loadPng(large)).rejects.toThrow('6 МиБ')
    expect(read).not.toHaveBeenCalled()
  })

  it.each([[0, 1], [1, 0], [1, 4097], [4097, 1], [2049, 2048], [0xffffffff, 1]])(
    'отклоняет размер %i × %i до декодирования', async (w, h) => {
      const input = Buffer.concat([signature, header(w, h), image, end])
      await expect(loadPng(file(input))).rejects.toThrow('4096')
      expect(() => validatePng(uri(input), w, h)).toThrow('4096')
    },
  )

  it('сохраняет палитру и прозрачность, убирает текст и профиль', () => {
    const palette = block('PLTE', Buffer.from([220, 100, 34, 120, 0, 0]))
    const alpha = block('tRNS', Buffer.from([45, 122]))
    const data = block('IDAT', deflateSync(Buffer.from([0, 128])))
    const expected = [signature, header(1, 1, 3, 1), palette, alpha, data, end]
    const parts = [...expected]
    parts.splice(2, 0, block('iCCP', Buffer.from('profile')), block('tEXt', Buffer.from('caption')))
    const parsed = inspectPng(Buffer.concat(parts))
    expect(Buffer.concat(parsed.parts)).toEqual(Buffer.concat(expected))
    expect(pngRows(parsed).size).toBe(2)
    expect(() => validatePng(uri(Buffer.concat(expected)), 1, 1)).toThrow()
  })

  it('проверяет границы строк и фильтры в семи проходах Adam7 на произвольных порциях данных', () => {
    const rows = pngRows(inspectPng(Buffer.concat([signature, header(8, 8, 6, 8, 1), image, end])))
    expect(rows.size).toBe(8 * 8 * 4 + 15)
    for (const width of [1, 1, 2, 2, 2, 4, 4, 4, 4, 4, 4, 8, 8, 8, 8]) {
      rows.check(Buffer.from([1, 255]))
      rows.check(Buffer.alloc(4 * width - 1, 255))
    }
    rows.finish()
  })

  it('отбрасывает повреждённый поток до растрового декодера', async () => {
    const decode = vi.fn()
    vi.stubGlobal('createImageBitmap', decode)
    const input = Buffer.concat([signature, header(), block('IDAT', deflateSync(pixel.subarray(0, 2))), end])
    await expect(loadPng(file(input))).rejects.toThrow('декодировать')
    expect(decode).not.toHaveBeenCalled()
  })

  it('сверяет размеры декодированного изображения и освобождает его при ошибке', async () => {
    const close = vi.fn()
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 2, close }))
    vi.stubGlobal('document', { createElement: () => ({}) })
    await expect(loadPng(file(png))).rejects.toThrow('после декодирования')
    expect(close).toHaveBeenCalledOnce()
  })
})

describe('сохранение рисунка в локальной сцене', () => {
  it('принимает статический RGBA и RGB с потоком в нескольких блоках', () => {
    validatePng(uri(png), 1, 1)
    const raw = deflateSync(Buffer.from([4, 0, 0, 0]))
    const input = Buffer.concat([
      signature, header(1, 1, 2), block('IDAT', raw.subarray(0, 4)), block('IDAT', raw.subarray(4)), end,
    ])
    validatePng(uri(input), 1, 1)
  })

  it('сверяет размеры с описанием и строго проверяет URI', () => {
    expect(() => validatePng(uri(png), 1, 2)).toThrow('Размер PNG')
    for (const value of ['https://localhost/face.png', 'data:image/svg+xml;base64,QQ==',
      uri(png) + ' ', pngPrefix + 'A'.repeat(4 * maxPngBytes / 3 + 4)]) {
      expect(() => validatePng(value, 1, 1)).toThrow()
    }
  })

  it('отвергает повреждённые блоки, анимацию, метаданные и дописанные данные', () => {
    const broken = Buffer.from(image)
    broken[10] ^= 0xff
    for (const contents of [
      [image, end], [signature, header(), image], [signature, header(), end],
      [signature, header(), broken, end], [signature, header(), header(), image, end],
      [signature, header(), block('tEXt', Buffer.from('private')), image, end],
      [signature, header(), block('acTL'), image, end], [png, end],
    ]) {
      expect(() => validatePng(uri(Buffer.concat(contents)), 1, 1)).toThrow()
    }
  })

  it('ограничивает распаковку размерами растра и проверяет его до конца', () => {
    for (const compressed of [
      deflateSync(Buffer.alloc(1024 * 1024)), deflateSync(pixel.subarray(0, 4)),
      deflateSync(Buffer.from([5, 0, 0, 0, 0])), deflateSync(pixel).subarray(0, 4),
      Buffer.concat([deflateSync(pixel), deflateSync(pixel)]),
    ]) {
      const input = Buffer.concat([signature, header(), block('IDAT', compressed), end])
      expect(() => validatePng(uri(input), 1, 1)).toThrow('повреждён')
    }
  })
})
