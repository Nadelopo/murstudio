import type { Page } from '@playwright/test'
import type { SceneFrame } from '../../src/obs/protocol'
import { expect, test } from './fixture'
import { canvasPixels } from './synthetic-camera'

type FrameOptions = {
  age?: number
  mask?: 'red' | 'blue'
  roll?: number
  delayLoad?: boolean
}

type ViewerWindow = typeof window & {
  feed: {
    frame(options: FrameOptions): void
    disconnect(event: 'error' | 'clear'): void
    release?: () => void
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'))
  await page.addInitScript(() => {
    let hold = false
    const viewer = window as ViewerWindow
    // Браузер декодирует настоящий WebP, задерживаем только доставку события load.
    window.Image = new Proxy(window.Image, {
      construct(target, args) {
        const image = Reflect.construct(target, args) as HTMLImageElement
        if (hold) {
          hold = false
          image.addEventListener('load', event => {
            event.stopImmediatePropagation()
            viewer.feed.release = () => {
              delete viewer.feed.release
              image.onload?.call(image, event)
            }
          }, { once: true })
        }

        return image
      },
    })

    function encode(color: string) {
      const canvas = document.createElement('canvas')
      canvas.width = 600
      canvas.height = 440
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = color
      for (const [x, y] of [[189, 161], [406, 156], [305, 252]]) {
        ctx.beginPath()
        ctx.ellipse(x, y, 34, 20, 0, 0, Math.PI * 2)
        ctx.fill()
      }

      return canvas.toDataURL('image/webp')
    }

    class FakeStream extends EventTarget {
      onerror?: (event: Event) => void
      constructor(url: string) {
        super()
        if (new URL(url, location.href).pathname !== '/_mur/view') {
          throw new Error('Неожиданная подписка на ' + url)
        }
        viewer.feed = {
          frame: ({ age = 0, mask, roll = 0.1, delayLoad = false }) => {
            hold = delayLoad
            const frame: SceneFrame = {
              character: 'cat',
              mode: 'cutout',
              captured: Date.now() - age,
              masked: true,
              mask: mask && encode(mask),
              drawing: {
                time: 0,
                shake: 0,
                pose: { roll, x: 0, y: 0, jaw: 0, blinkLeft: 0, blinkRight: 0, smileLeft: 0, smileRight: 0 },
              },
            }
            this.dispatchEvent(new MessageEvent('frame', { data: JSON.stringify(frame) }))
          },
          disconnect: name => {
            const event = new Event(name)
            this.dispatchEvent(event)
            if (name === 'error') {
              this.onerror?.(event)
            }
          },
        }
      }
      close() {
        delete this.onerror
      }
    }
    Object.assign(window, { EventSource: FakeStream })
  })
  await page.goto('/obs')
  await expect(page.locator('#app.output > svg#cat')).toBeAttached()
  await expect(page.locator('#cat')).toBeHidden()
})

async function send(page: Page, options: FrameOptions) {
  await page.evaluate(values => (window as ViewerWindow).feed.frame(values), options)
  if (options.delayLoad) {
    await expect.poll(() => page.evaluate(() => !!(window as ViewerWindow).feed.release)).toBe(true)
  }
}

async function release(page: Page) {
  await page.evaluate(() => (window as ViewerWindow).feed.release!())
}

async function checkMask(page: Page, color: 'red' | 'blue') {
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  await expect.poll(() => page.locator('#inserts canvas').evaluate((canvas: HTMLCanvasElement) => {
    const [red, , blue, alpha] = canvas.getContext('2d')!.getImageData(378, 322, 1, 1).data
    if (!alpha) {
      return null
    }

    return red > blue ? 'red' : 'blue'
  })).toBe(color)
  expect((await canvasPixels(page)).centers).toEqual([255, 255, 255])
}

async function checkEmpty(page: Page) {
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  expect(await canvasPixels(page)).toMatchObject({ opaque: 0, feather: 0 })
}

test('OBS сбрасывает старую маску через 300 мс от captured при потере нового WebP', async ({ page }) => {
  const head = page.locator('#head')
  const neutral = await head.getAttribute('transform')
  await send(page, { mask: 'red', age: 40 })
  await checkMask(page, 'red')
  const previous = await head.getAttribute('transform')
  expect(previous).not.toBe(neutral)

  // В новом кадре пакет с WebP потерялся, дошли только два повтора с одной меткой.
  await page.clock.runFor(100)
  await send(page, { roll: -0.2 })
  await page.clock.runFor(90)
  await send(page, { age: 90, roll: -0.2 })
  await page.clock.runFor(69)
  expect(await head.getAttribute('transform')).toBe(previous)
  await checkMask(page, 'red')

  await page.clock.runFor(1)
  await checkEmpty(page)
  await expect(page.locator('#cat')).toBeVisible()
  await expect(page.locator('#features')).toHaveAttribute('display', 'inline')
  await expect(head).toHaveAttribute('transform', /rotate\(-11\.46 /)
  await page.clock.runFor(139)
  await expect(head).toHaveAttribute('transform', /rotate\(-11\.46 /)
  await page.clock.runFor(1)
  expect(await head.getAttribute('transform')).toBe(neutral)
  await send(page, { mask: 'blue' })
  await checkMask(page, 'blue')
})

test('OBS игнорирует запоздалый onload после нового кадра и истечения срока маски', async ({ page }) => {
  await send(page, { mask: 'red', delayLoad: true })
  await page.clock.runFor(50)
  await send(page, { mask: 'blue' })
  await checkMask(page, 'blue')
  await release(page)
  await checkMask(page, 'blue')

  await page.clock.runFor(300)
  await checkEmpty(page)
  await send(page, { mask: 'red', delayLoad: true })
  await page.clock.runFor(301)
  await release(page)
  await checkEmpty(page)
})

for (const signal of ['error', 'clear'] as const) {
  test('OBS очищает сцену при ' + signal + ' и не показывает позднюю маску', async ({ page }) => {
    await send(page, { mask: 'red' })
    await checkMask(page, 'red')
    await page.clock.runFor(40)
    await send(page, { mask: 'blue', delayLoad: true })
    await page.evaluate(event => (window as ViewerWindow).feed.disconnect(event), signal)
    await checkEmpty(page)
    await release(page)
    await checkEmpty(page)
    await expect(page.locator('#cat')).toBeHidden()
    await expect(page.locator('#eye-left')).toBeHidden()

    await page.clock.runFor(50)
    await send(page, { mask: 'blue' })
    await checkMask(page, 'blue')
    await expect(page.locator('#cat')).toBeVisible()
  })
}
