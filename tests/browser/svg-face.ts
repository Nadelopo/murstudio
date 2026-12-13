import type { Locator, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { expect, test } from './connected'

export function drawing(file = 'face', name = 'Герой.svg') {
  const folder = file.startsWith('face') || file === 'rabbit' ? 'docs/examples' : 'tests/fixtures/svg-face'
  return { name, mimeType: 'image/svg+xml', buffer: readFileSync(folder + '/' + file + '.svg') }
}

export const editorOf = (page: Page) => page.getByRole('dialog', { name: 'Настройка лица' })
export const command = (root: Locator, name: string) => root.getByRole('button', { name, exact: true })
export const part = (root: Locator, role: string) => root.locator('[data-face-role="' + role + '"]')

export async function uploadAgain(page: Page, editor: Locator, file: string, ready = false) {
  const choosing = page.waitForEvent('filechooser')
  await command(editor, ready ? 'Заменить SVG' : 'Загрузить исправленный SVG').click()
  await (await choosing).setFiles(drawing(file))
}

export async function dropSvg(page: Page, file: string, count = 1) {
  // Студия монтируется после динамического импорта App.vue. Событие load
  // может прийти до установки оконных обработчиков перетаскивания.
  await expect(page.locator('.character-toggle')).toBeAttached()
  const accepted = await page.evaluate(({ data, count }) => {
    const dataTransfer = new DataTransfer()
    for (let i = 0; i < count; i++) {
      dataTransfer.items.add(new File([data], 'Герой.svg', { type: 'image/svg+xml' }))
    }
    const send = (type: string) => !document.body.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }))
    return send('dragover') && send('drop')
  }, { data: drawing(file).buffer.toString(), count })
  expect(accepted).toBe(true)
}

export async function clickDrawing(page: Page, role: string, x: number, y: number) {
  const editor = editorOf(page)
  await command(editor, 'Выбрать на рисунке — ' + role).click()
  const svg = editor.locator('svg[data-art]')
  await svg.scrollIntoViewIfNeeded()
  const point = await svg.evaluate((node, coords) => {
    const point = new DOMPoint(...coords).matrixTransform((node as SVGSVGElement).getScreenCTM()!)
    return { x: point.x, y: point.y }
  }, [x, y])
  await page.mouse.move(point.x, point.y)
  await expect(svg.locator('[data-highlight] rect')).toHaveCount(2)
  await page.mouse.click(point.x, point.y)
  await expect(command(editor, 'Вернуться к ролям')).toHaveCount(0)
}

export async function snapshot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' })
}

export async function raster(editor: Locator, coordinates: number[][]) {
  return editor.locator('svg[data-art]').evaluate(async (node, coordinates) => {
    const copy = node.cloneNode(true) as SVGSVGElement
    const { width, height } = copy.viewBox.baseVal
    copy.setAttribute('width', String(width))
    copy.setAttribute('height', String(height))
    copy.removeAttribute('x')
    copy.removeAttribute('y')
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy))
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    return coordinates.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data))
  }, coordinates)
}
