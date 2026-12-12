import type { Page } from '@playwright/test'
import { measureFace, type Point } from '../../src/core/face'

function measurement(offset: number) {
  const points: Point[] = []
  const sin = Math.sin(0.26)
  const cos = Math.cos(0.26)
  function point(index: number, x: number, y: number) {
    points[index] = {
      x: (320 + offset + x * cos - y * sin) / 640,
      y: (240 + x * sin + y * cos) / 480,
    }
  }

  for (const [x, a, b, top, bottom] of [[-108, 33, 133, 159, 145], [108, 362, 263, 386, 374]]) {
    point(a, x - 50, -60)
    point(b, x + 50, -60)
    point(top, x, -75)
    point(bottom, x, -45)
  }
  point(61, -68, 85)
  point(291, 68, 85)
  point(0, 0, 53)
  point(17, 0, 117)
  return measureFace({ width: 640, height: 480, points, scores: {} })
}

export async function markTracker(page: Page) {
  // Имитация только вычисления точек. Видеодорожка, перенос ImageBitmap,
  // ожидание результата и оба слоя Canvas 2D остаются в рабочем коде.
  await page.route('**/tracker.worker-*.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      const poses = ${JSON.stringify([measurement(-75), measurement(75)])}
      const ctx = new OffscreenCanvas(1, 1).getContext('2d')
      self.onmessage = ({ data: { bitmap } }) => {
        ctx.drawImage(bitmap, 0, 0, 1, 1, 0, 0, 1, 1)
        const i = Number(ctx.getImageData(0, 0, 1, 1).data[0] > 128)
        setTimeout(() => postMessage({ kind: 'result', face: poses[i], bitmap }, [bitmap]), 56)
      }
      postMessage({ kind: 'ready' })
    `,
  }))
}
