import { packFragments, tileHeight, tileWidth } from '../shared/fragments'

export function encodeWebP(canvas: HTMLCanvasElement) {
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.84))
}

// Проверяем настоящий пакет с альфа-каналом: toBlob может молча вернуть PNG.
async function probe() {
  let image: ImageBitmap | undefined
  try {
    const canvas = document.createElement('canvas')
    canvas.width = tileWidth * 3
    canvas.height = tileHeight
    const ctx = canvas.getContext('2d')!
    ctx.fillRect(0, 0, 8, 8)
    const blob = await encodeWebP(canvas)
    if (blob?.type !== 'image/webp') {
      return false
    }

    const stamp = { session: '0'.repeat(22), generation: 1, seq: 1, capturedAt: 0 }
    if (!packFragments(stamp, await blob.arrayBuffer())) {
      return false
    }

    image = await createImageBitmap(blob)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0)
    const pixels = ctx.getImageData(0, 0, 16, 1).data
    return image.width === canvas.width && image.height === canvas.height && pixels[3] === 255 && !pixels[63]
  } catch {
    return false
  } finally {
    image?.close()
  }
}

let result: Promise<boolean> | undefined

export function supportsWebP() {
  return result ??= probe()
}
