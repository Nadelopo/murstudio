import { test, expect } from './fixture'
import { characters } from '../../src/core/characters'
import { button, canvasPixels, inspectCamera, syntheticCamera } from './synthetic-camera'

test('шесть персонажей во всех трёх режимах, сборка слоёв без потери анимации', async ({ page }) => {
  test.setTimeout(80000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const gallery = button(page, 'Выбрать персонажа')
  const root = page.locator('#cat')
  const box = await root.boundingBox()
  await page.evaluate(() => document.fonts.ready)
  await gallery.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await page.locator('.characters img').evaluateAll(async images => {
    await Promise.all(images.map(image => (image as HTMLImageElement).decode()))
    return images.length
  })).toBe(6)
  await page.screenshot({ path: test.info().outputPath('gallery.png') })
  await page.keyboard.press('Escape')

  for (const [mode, title] of [['voice', 'Голос'], ['avatar', 'Мимика'], ['cutout', 'Живое лицо']]) {
    await button(page, title).click()
    if (mode === 'cutout') await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible')

    for (const item of characters) {
      await gallery.click()
      await button(page, item.name).click()
      await expect(root).toHaveAttribute('data-character', item.id)
      await expect(page.locator('main')).toHaveAttribute('data-mode', mode)
      expect(await root.boundingBox()).toEqual(box)
      const valid = await root.evaluate(svg => {
        const ids = Array.from(svg.querySelectorAll('[id]'), el => el.id)
        const refs = Array.from(svg.innerHTML.matchAll(/(?:url\(#|href="#)([^)"]+)/g), match => match[1])
        return {
          unique: new Set(ids).size === ids.length,
          broken: refs.filter(id => !ids.includes(id)),
          body: svg.querySelector('#body')!.childElementCount,
          face: svg.querySelector('#base')!.childElementCount,
        }
      })
      expect(valid.unique).toBe(true)
      expect(valid.broken).toEqual([])
      expect(valid.face).toBeGreaterThan(0)
      if (item.id === 'potato') {
        expect(valid.body).toBe(0)
        await expect(page.locator('#front > *')).toHaveCount(0)
        await expect(page.locator('#decoration')).toBeHidden()
        await expect(page.locator('#brows')).toBeHidden()
        await page.locator('#base image').evaluate(async (node: SVGImageElement) => {
          const thumbnail = new Image()
          thumbnail.src = node.href.baseVal
          await thumbnail.decode()
        })
      } else {
        expect(valid.body).toBeGreaterThan(0)
        await expect(page.locator('#brows')).toBeVisible()
        await expect(page.locator('#features')).not.toHaveAttribute('transform')
      }
      const live = mode === 'cutout'
      await expect(page.locator('#features')).toHaveAttribute('display', live ? 'none' : 'inline')
      expect((await canvasPixels(page)).opaque > 0).toBe(live)
      await page.mouse.move(2, 2)
      await page.locator('.stage').screenshot({ path: test.info().outputPath(item.id + '-' + mode + '.png') })
    }
  }

  await page.reload()
  await expect(root).toHaveAttribute('data-character', 'ghost')
  await expect(page.locator('main')).toHaveAttribute('data-mode', 'voice')
  await page.setViewportSize({ width: 360, height: 740 })
  await gallery.click()
  await page.screenshot({ path: test.info().outputPath('gallery-mobile.png') })
  await button(page, 'Картошка').click()
  await expect(root).toHaveAttribute('data-character', 'potato')
})

test('примерка при работающей камере не переоткрывает поток, сохраняет маски и калибровку', async ({ page }) => {
  await syntheticCamera(page)
  await page.goto('/')
  await button(page, 'Живое лицо').click()
  await button(page, 'Включить камеру').click()
  await expect(page.locator('#inserts')).toHaveAttribute('visibility', 'visible', { timeout: 20000 })
  await button(page, 'Калибровать').click()
  for (const [name, id] of [['Акула', 'shark'], ['Картошка', 'potato'], ['Кот', 'cat']]) {
    await button(page, 'Выбрать персонажа').click()
    await button(page, name).click()
    await expect(page.locator('#cat')).toHaveAttribute('data-character', id)
    await expect(page.getByText('Нейтральное положение сохранено')).toBeVisible()
    // Время жизни кадра может истечь между двумя обращениями к странице.
    // Берём пиксели именно первого видимого образца, не повторяя проверку цвета.
    let centers: number[] = []
    await expect.poll(async () => {
      const sample = await canvasPixels(page)
      centers = sample.centers
      return sample.visible
    }).toBe(true)
    expect(centers).toEqual([255, 255, 255])
  }
  expect((await inspectCamera(page)).workers).toBe(1)
  expect((await inspectCamera(page)).requests).toHaveLength(1)
  await button(page, 'Мимика').click()
  expect((await canvasPixels(page)).opaque).toBe(0)
  await button(page, 'Выключить камеру').click()
})

test('края трёх масок остаются внутри вытянутого клубня при размере 130% и сдвигах ±30', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Выбрать персонажа').click()
  await button(page, 'Картошка').click()
  const outside = await page.locator('#base image').evaluate(async (node: SVGImageElement) => {
    const skin = new Image()
    skin.src = node.href.baseVal
    await skin.decode()
    const canvas = new OffscreenCanvas(skin.width, skin.height)
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(skin, 0, 0)
    const { data } = ctx.getImageData(0, 0, skin.width, skin.height)
    const layer = document.querySelector<SVGForeignObjectElement>('#inserts')!
    const matrix = layer.transform.baseVal.consolidate()!.matrix
    let missed = 0
    for (const [cx, cy, width] of [[467, 491, 183], [684, 486, 183], [583, 580, 207], [583, 595, 207]]) {
      for (const offsetX of [-30, 30]) {
        for (const offsetY of [-30, 30]) {
          for (let degree = 0; degree < 360; degree++) {
            const angle = degree * Math.PI / 180
            const radius = width * 1.3 / 2
            const point = new DOMPoint(cx + offsetX + Math.cos(angle) * radius,
              cy + offsetY + Math.sin(angle) * radius * .94).matrixTransform(matrix)
            const x = Math.round(skin.width * (point.x - node.x.baseVal.value) / node.width.baseVal.value)
            const y = Math.round(skin.height * (point.y - node.y.baseVal.value) / node.height.baseVal.value)
            if (!(data[4 * (y * skin.width + x) + 3] > 220)) missed++
          }
        }
      }
    }

    return missed
  })
  expect(outside).toBe(0)
})
