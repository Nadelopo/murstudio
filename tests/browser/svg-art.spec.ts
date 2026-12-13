import { readFileSync } from 'node:fs'
import { btn, connectOutput, expect, test, pair } from './connected'
import { artLayout, loadArtWithStandardFace, value } from './art'
import { blink } from '../web/fixture'

function rabbit() {
  return { name: 'Заяц.svg', mimeType: 'image/svg+xml', buffer: readFileSync('docs/examples/rabbit.svg') }
}

test('узкий SVG с отдельными ушами, примерка и подмигивание прямо с телефона, перезагрузка OBS', async ({
  page, phone, obs,
}) => {
  test.setTimeout(60000)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await connectOutput(page, obs)
  await btn(page, 'Телефон').click()
  await pair(page, phone)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  const editor = await loadArtWithStandardFace(page, rabbit())
  const root = obs.locator('#cat')
  await expect(editor.locator('[data-layer=ears]')).toHaveCount(1)
  await expect(editor.locator('svg#head')).toHaveCount(0)
  await expect(root.locator('[data-layer]')).toHaveCount(0)
  await value(editor, 'Положение Y, %', 43)
  await value(editor, 'Высота, %', 11)
  await btn(page, 'Симметрия глаз').click()
  await btn(page, 'Рот').click()
  await value(editor, 'Положение Y, %', 56)
  await value(editor, 'Ширина, %', 27)
  await page.screenshot({ path: test.info().outputPath('editor-svg.png'), animations: 'disabled' })
  await btn(page, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await expect(root.locator('[data-art=svg]')).toBeVisible()
  await expect(root.locator('[data-layer]')).toHaveCount(4)
  await expect(root.locator('[data-layer=ears] path')).toHaveCount(4)
  expect(await root.locator('[data-art]').evaluate(node =>
    Number(node.getAttribute('width')) / Number(node.getAttribute('height')))).toBeCloseTo(360 / 620, 6)
  const layout = await artLayout(page.locator('.character > #cat'))
  expect(await artLayout(root)).toEqual(layout)
  await blink(phone, obs)
  await page.screenshot({ path: test.info().outputPath('studio-svg.png'), animations: 'disabled' })
  await page.close()
  await obs.reload()
  await expect(root.locator('[data-layer=ears]')).toBeVisible()
  expect(await artLayout(root)).toEqual(layout)
  await expect(phone.getByRole('status')).toHaveText('Подключено', { timeout: 16000 })
  await blink(phone, obs)
  await obs.screenshot({ path: test.info().outputPath('obs-svg.png'), omitBackground: true })
  await expect(phone.locator('[data-art], [data-layer=ears]')).toHaveCount(0)
})

test('опасный или неподдерживаемый SVG не исполняется и не меняет готовый образ', async ({ page, obs }) => {
  test.setTimeout(60000)
  await page.goto('/')
  await connectOutput(page, obs)
  const editor = await loadArtWithStandardFace(page, rabbit())
  await btn(page, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await expect(obs.locator('[data-layer=ears]')).toHaveCount(1)
  const outside: string[] = []
  page.on('request', request => {
    if (request.url().includes('private-test') || request.url().endsWith('/_mur/character')) {
      outside.push(request.method())
    }
  })
  await btn(page, 'Выбрать персонажа').click()
  const file = page.locator('.gallery input[type=file]')
  const invalid = [
    ['script', '<script>document.body.dataset.bad=1</script>'],
    ['script', '<path onclick="alert(1)" d="M0 0 L2 2"/>'],
    ['image', '<image href="https://invalid.example/private-test.png"/>'],
    ['foreign', '<foreignObject><p xmlns="http://www.w3.org/1999/xhtml">bad</p></foreignObject>'],
    ['style', '<rect style="fill:red" width="2" height="2"/>'],
    ['link', '<rect fill="url(/private-test)" width="2" height="2"/>'],
    ['link', '<use href="#cat"/>'],
    ['text', '<text>Преобразуйте меня в кривые</text>'],
    ['duplicate', '<g id="ears"><g id="ears"><circle r="1"/></g></g>'],
    ['animation', '<animate attributeName="fill" dur="1s"/>'],
    ['path', '<path d="M NaN 0"/>'],
  ]
  for (const [code, tag] of invalid) {
    const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12">' + tag + '</svg>'
    await file.setInputFiles({ name: 'bad.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(source) })
    const alert = page.locator('.gallery [role=alert]')
    await expect(alert).toContainText('Слои не проверены')
    await expect(alert.locator('[data-issue="' + code + '"]')).toBeVisible()
    await expect(alert).not.toContainText('PNG')
    await expect(editor).toHaveCount(0)
    await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '1')
    expect(await page.evaluate(() => document.body.dataset.bad)).toBeUndefined()
  }
  expect(outside).toEqual([])
})

test('точная подстройка SVG не зависит от масштаба viewBox, размеры должны быть положительными', async ({ page }) => {
  await page.goto('/')
  const art = (width: number) => ({
    ...rabbit(),
    buffer: Buffer.from('<svg width="' + width + '" height="600" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>'),
  })
  await btn(page, 'Выбрать персонажа').click()
  await page.locator('.gallery input[type=file]').setInputFiles(art(-1))
  await expect(page.locator('.gallery [role=alert]')).toContainText('положительные')
  await btn(page, 'Закрыть').click()
  const editor = await loadArtWithStandardFace(page, art(600))
  await editor.locator('[data-feature=left]').press('ArrowRight')
  await expect(editor.getByLabel('Положение X, %')).toHaveValue('33.1')
  await editor.locator('[data-feature=left]').press('Shift+ArrowLeft')
  await expect(editor.getByLabel('Положение X, %')).toHaveValue('32.1')
})
