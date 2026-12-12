import { checkPngSize, inspectPng, pngRows } from './png'

async function encode(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) {
    throw new Error('Не удалось сохранить PNG. Уменьшите рисунок.')
  }

  checkPngSize(blob.size)
  const image = inspectPng(new Uint8Array(await blob.arrayBuffer()))
  if (image.width !== canvas.width || image.height !== canvas.height) {
    throw new Error('При сохранении изменился размер рисунка. Повторите загрузку.')
  }

  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('Не удалось прочитать PNG. Загрузите файл ещё раз.'))
    reader.readAsDataURL(new Blob(image.parts, { type: 'image/png' }))
  })
}

export async function loadPng(file: File) {
  checkPngSize(file.size)
  const source = inspectPng(new Uint8Array(await file.arrayBuffer()))
  const { width, height } = source

  // Декодер браузера иногда показывает даже неполный PNG. Проверяем поток
  // до отрисовки и прекращаем распаковку, как только вышли за размер растра.
  const rows = pngRows(source)
  const reader = new Blob(source.compressed).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  let bitmap: ImageBitmap
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rows.check(value)
    }
    rows.finish()
    bitmap = await createImageBitmap(new Blob(source.parts, { type: 'image/png' }))
  } catch {
    await reader.cancel().catch(() => {})
    throw new Error('Не удалось декодировать PNG целиком. Экспортируйте рисунок ещё раз.')
  }

  const canvas = document.createElement('canvas')
  try {
    if (bitmap.width !== width || bitmap.height !== height) {
      throw new Error('Размер PNG после декодирования не совпадает с исходным.')
    }
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { alpha: true })
    if (!context) {
      throw new Error('Браузер не смог открыть холст. Уменьшите рисунок.')
    }

    context.drawImage(bitmap, 0, 0)
    return { width, height, data: await encode(canvas) }
  } finally {
    bitmap.close()
    canvas.width = canvas.height = 0
  }
}
