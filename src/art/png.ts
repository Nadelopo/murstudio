export const maxPngBytes = 6 * 1024 * 1024
export const maxPngSide = 4096
export const maxPngPixels = 4_194_304
export const pngPrefix = 'data:image/png;base64,'

const signature = [137, 80, 78, 71, 13, 10, 26, 10]
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  }
  return value
})

function checksum(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
  }
  return (crc ^ 0xffffffff) >>> 0
}

function damaged(): never {
  throw new Error('PNG повреждён. Экспортируйте рисунок ещё раз.')
}

export function checkPngSize(size: number) {
  if (size > maxPngBytes) {
    throw new Error('PNG должен занимать не больше 6 МиБ. Уменьшите рисунок.')
  }
}

// В декодер попадают только данные изображения, без профилей, текста и EXIF.
// В локальном хранилище дополнительно разрешаем только результат Canvas.
export function inspectPng<T extends ArrayBufferLike>(bytes: Uint8Array<T>, canonical = false) {
  checkPngSize(bytes.length)
  if (!signature.every((byte, index) => bytes[index] === byte)) {
    throw new Error('Нужен файл PNG. Экспортируйте рисунок в PNG и повторите загрузку.')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts = [bytes.subarray(0, 8)]
  const compressed: Uint8Array<T>[] = []
  let width = 0
  let height = 0
  let depth = 0
  let color = 0
  let interlace = 0
  let palette = 0
  let transparency = false
  let ended = false
  let chunks = 0

  for (let start = 8; start + 12 <= bytes.length;) {
    const length = view.getUint32(start)
    const offset = start + 8
    const end = offset + length
    if (++chunks > 8192 || end + 4 > bytes.length ||
      checksum(bytes.subarray(start + 4, end)) !== view.getUint32(end)) {
      damaged()
    }

    const type = String.fromCharCode(...bytes.subarray(start + 4, offset))
    if (!/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(type) || (!width && type !== 'IHDR')) {
      damaged()
    }

    const block = bytes.subarray(start, end + 4)
    start = end + 4
    if (compressed.length && type !== 'IDAT') {
      ended = true
    }

    switch (type) {
      case 'IHDR':
        if (width || length !== 13) {
          damaged()
        }
        width = view.getUint32(offset)
        height = view.getUint32(offset + 4)
        if (!width || !height || width > maxPngSide || height > maxPngSide || width * height > maxPngPixels) {
          throw new Error('Размер PNG — от 1 до 4096 пикселей по каждой стороне и не более 4 194 304 пикселей всего.')
        }

        depth = bytes[offset + 8]
        color = bytes[offset + 9]
        interlace = bytes[offset + 12]
        if (![0, 2, 3, 4, 6].includes(color) || ![1, 2, 4, 8, 16].includes(depth) ||
          (color === 3 && depth === 16) || (color !== 0 && color !== 3 && depth < 8) ||
          bytes[offset + 10] || bytes[offset + 11] || interlace > 1 ||
          (canonical && (depth !== 8 || (color !== 2 && color !== 6) || interlace))) {
          damaged()
        }
        break
      case 'PLTE':
        if (canonical || palette || transparency || compressed.length || !length || length % 3 ||
          length > 768 || color === 0 || color === 4 || (color === 3 && length > 3 * 2 ** depth)) {
          damaged()
        }
        palette = length / 3
        break
      case 'tRNS':
        if (canonical || transparency || compressed.length || !length ||
          !((color === 3 && length <= palette) || (color === 0 && length === 2) || (color === 2 && length === 6))) {
          damaged()
        }
        transparency = true
        break
      case 'IDAT':
        if (ended || (color === 3 && !palette)) {
          damaged()
        }
        compressed.push(bytes.subarray(offset, end))
        break
      case 'IEND': {
        if (length || !compressed.length || start !== bytes.length) {
          damaged()
        }
        parts.push(block)
        const bits = [1, 0, 3, 1, 2, 0, 4][color] * depth
        return { width, height, bits, interlace, parts, compressed }
      }
      case 'acTL':
      case 'fcTL':
      case 'fdAT':
        throw new Error('Анимированный PNG не поддерживается. Сохраните один кадр в PNG.')
      default:
        if (canonical || /^[A-Z]/.test(type)) {
          damaged()
        }
        continue
    }

    parts.push(block)
  }
  return damaged()
}

// Для Adam7 каждый из семи проходов содержит собственные строки с байтом фильтра.
const adam7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
]

export function pngRows({ width, height, bits, interlace }: ReturnType<typeof inspectPng>) {
  const rows: number[] = []
  for (const [x, y, dx, dy] of interlace ? adam7 : [[0, 0, 1, 1]]) {
    if (width <= x) continue

    const stride = 1 + Math.ceil(Math.ceil((width - x) / dx) * bits / 8)
    for (let i = y; i < height; i += dy) {
      rows.push(stride)
    }
  }

  let row = 0
  let offset = 0
  return {
    size: rows.reduce((total, size) => total + size, 0),
    check(data: Uint8Array) {
      while (offset < data.length) {
        if (row === rows.length || data[offset] > 4) {
          damaged()
        }
        offset += rows[row++]
      }
      offset -= data.length
    },
    finish() {
      if (row !== rows.length || offset) {
        damaged()
      }
    },
  }
}
