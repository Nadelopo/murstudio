import type { Locator, Page } from '@playwright/test'
import { btn, expect } from './connected'

// Новый рисунок без заранее размеченных черт. Фон холста прозрачный.
export async function whale(page: Page) {
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 960
    canvas.height = 480
    const ctx = canvas.getContext('2d')!
    ctx.lineJoin = ctx.lineCap = 'round'
    ctx.lineWidth = 12
    ctx.strokeStyle = '#172d61'
    function shape(d: string, fill: string | CanvasGradient, stroke = true) {
      const path = new Path2D(d)
      ctx.fillStyle = fill
      ctx.fill(path)
      if (stroke) {
        ctx.stroke(path)
      }
    }
    const blue = ctx.createLinearGradient(0, 60, 0, 400)
    blue.addColorStop(0, '#96f2fc')
    blue.addColorStop(.55, '#60c9ef')
    blue.addColorStop(1, '#397fda')
    shape('M690 210 Q815 299 821 175 Q775 132 792 62 Q865 77 866 135 Q890 95 942 105 Q928 205 865 199 Q861 411 644 396Z', blue)
    shape('M340 119 Q198 20 85 115 Q139 123 149 143 Q66 136 30 180 Q163 227 276 168Z', '#6790ee')
    const body = 'M155 243 C150 -10 686 -63 776 228 C842 445 557 459 403 435 Q146 432 155 243Z'
    shape(body, blue)
    ctx.save()
    ctx.clip(new Path2D(body))
    shape('M122 337 Q430 276 567 332 Q738 408 871 272 L826 508 H124Z', '#e3fdff')
    ctx.restore()
    ctx.stroke(new Path2D(body))
    shape('M290 329 Q87 259 90 358 Q139 457 290 329Z', '#397fda')
    shape('M602 341 Q691 455 784 375 Q811 324 648 315Z', '#5bc1e9')
    ctx.lineWidth = 19
    ctx.strokeStyle = '#ccfaff'
    ctx.stroke(new Path2D('M236 167 Q267 119 332 99'))
    for (const [x, y, r] of [[387, 81, 11], [88, 247, 17], [126, 213, 9], [739, 116, 14]]) {
      ctx.beginPath()
      ctx.arc(x, y, r, 0, 2 * Math.PI)
      ctx.fillStyle = '#d1f6ff'
      ctx.fill()
    }
    return canvas.toDataURL('image/png').split(',')[1]
  })
  return { name: 'Кит.png', mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') }
}

type Upload = Awaited<ReturnType<typeof whale>>

export async function loadArt(page: Page, file: Upload | Promise<Upload> = whale(page)) {
  await btn(page, 'Выбрать персонажа').click()
  const gallery = page.locator('.gallery')
  await gallery.locator('input[type=file][accept*=".png"]').setInputFiles(await file)
  const editor = page.getByRole('dialog', { name: 'Настройка лица' })
  await expect(editor).toBeVisible({ timeout: 12000 })
  return editor
}

export async function loadArtWithStandardFace(page: Page, file: Upload) {
  const editor = await loadArt(page, file)
  await editor.getByRole('button', { name: 'Стандартное лицо', exact: true }).click()
  return editor
}

export async function value(editor: Locator, name: string, number: number) {
  const field = editor.getByLabel(name, { exact: true })
  await field.fill(String(number))
  await field.press('Enter')
}

export async function drag(page: Page, region: Locator, dx: number, dy: number) {
  await region.scrollIntoViewIfNeeded()
  const box = (await region.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  await page.mouse.up()
}

export async function artLayout(root: Locator) {
  return root.evaluate(node => {
    const eye = (id: string) => node.querySelector('#' + id)!.parentElement!.getAttribute('transform')
    return {
      left: eye('eye-left'), right: eye('eye-right'),
      mouth: node.querySelector('#mouth')!.getAttribute('transform'),
      revision: node.getAttribute('data-art-revision'),
      image: node.querySelector('[data-art]')?.getAttribute('width'),
    }
  })
}
