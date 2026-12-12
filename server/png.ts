import { inflateSync } from 'node:zlib'
import { inspectPng, maxPngBytes, pngPrefix, pngRows } from '../src/art/png'

export function validatePng(data: string, width: number, height: number) {
  if (typeof data !== 'string' || !data.startsWith(pngPrefix) ||
    data.length > pngPrefix.length + Math.ceil(maxPngBytes / 3) * 4) {
    throw new Error('Ожидается локальный PNG не больше 6 МиБ.')
  }

  const encoded = data.slice(pngPrefix.length)
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.toString('base64') !== encoded) {
    throw new Error('Неверная кодировка PNG.')
  }

  const image = inspectPng(bytes, true)
  if (image.width !== width || image.height !== height) {
    throw new Error('Размер PNG не совпадает с описанием персонажа.')
  }

  const rows = pngRows(image)
  const compressed = Buffer.concat(image.compressed)
  try {
    // В типах Node перегрузка info отсутствует. Сверяем также число реально
    // прочитанных байтов, чтобы отклонить данные за концом потока zlib.
    const result = inflateSync(compressed, { info: true, maxOutputLength: rows.size }) as unknown as {
      buffer: Buffer
      engine: { bytesWritten: number }
    }
    if (result.engine.bytesWritten !== compressed.length) {
      throw new Error()
    }
    rows.check(result.buffer)
    rows.finish()
  } catch {
    throw new Error('PNG повреждён. Экспортируйте рисунок ещё раз.')
  }
}
