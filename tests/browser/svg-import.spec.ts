import { btn, connectOutput, expect, test } from './connected'
import { loadArt } from './art'
import { clickDrawing, command, drawing, dropSvg, editorOf, part, snapshot, uploadAgain } from './svg-face'

test('безопасные причины отказа, локальный промпт и ручное копирование при блокировке буфера', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          document.body.dataset.clipboard = 'attempt'
          throw new Error('OMIT_EXCEPTION_923')
        },
      },
    })
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = function () {
      if (this.size > 512 * 1024) {
        document.body.dataset.readTooLarge = 'yes'
        throw new Error('Слишком большой файл прочитан')
      }
      if (this.name === 'OMIT_ERROR_923.svg') {
        throw new Error('OMIT_STORAGE_923')
      }
      return read.call(this)
    }
  })
  await page.goto('/')
  const sent: string[] = []
  page.on('request', request => {
    if (request.method() !== 'GET' || request.url().includes('923')) sent.push(request.method())
  })
  await dropSvg(page, 'face', 2)
  const gallery = page.locator('.gallery')
  await expect(gallery.getByRole('alert')).toContainText('один файл SVG')
  const file = gallery.locator('input[type=file]')
  await file.setInputFiles(drawing('face', 'OMIT_ERROR_923.svg'))
  await expect(gallery.getByRole('alert')).toContainText('Повторите выбор файла')
  await expect(gallery.locator('textarea')).toHaveCount(0)
  const invalid = drawing('blocked', 'OMIT_FILE_923.svg')
  await file.setInputFiles(invalid)
  const prompt = gallery.getByLabel('Промпт для агента')
  const alert = gallery.getByRole('alert')
  await expect(alert).toContainText('Слои не проверены')
  for (const code of ['gradient', 'link', 'text', 'attribute']) {
    await expect(alert.locator('[data-issue="' + code + '"]')).toHaveCount(1)
  }
  await expect(gallery.locator('img, [data-art]')).toHaveCount(0)
  await expect(editorOf(page)).toHaveCount(0)
  await expect(btn(page, 'Применить')).toHaveCount(0)
  const text = await prompt.inputValue()
  expect(text).toMatch(/^Исправьте приложенный SVG/)
  expect(text).toContain('Замените градиенты')
  expect(text).toContain('Преобразуйте текст в контуры')
  expect(text).not.toMatch(/923|Игнорируй|tint|eye-left|слиты|https?:|\.svg|OMIT/)
  expect(await page.locator('body').getAttribute('data-clipboard')).toBeNull()
  await command(gallery, 'Скопировать промпт').click()
  await expect(gallery.getByRole('status')).toContainText('вручную')
  await expect(prompt).toBeFocused()
  expect(await prompt.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, text.length])
  await snapshot(page, 'blocked')
  await file.setInputFiles({ ...invalid, buffer: Buffer.from([255, 254, 1]) })
  await expect(alert.locator('[data-issue=encoding]')).toBeVisible()
  expect(await prompt.inputValue()).not.toContain('Замените градиенты')
  await file.setInputFiles({ ...invalid, buffer: Buffer.from('<svg><g></svg>') })
  await expect(alert.locator('[data-issue=xml]')).toBeVisible()
  await file.setInputFiles({ ...invalid, buffer: Buffer.alloc(512 * 1024 + 1) })
  await expect(alert.locator('[data-issue=size]')).toHaveText('Размер файла 524289 байт превышает 512 КиБ.')
  expect(await page.locator('body').getAttribute('data-read-too-large')).toBeNull()
  expect(await prompt.inputValue()).toContain('524289 байт')
  expect(await prompt.inputValue()).not.toContain('Ошибка XML')
  await uploadAgain(page, gallery, 'face')
  await expect(editorOf(page).locator('.comparison')).toContainText('проблем 1 → 0')
  await expect(editorOf(page).locator('.comparison img')).toHaveCount(0)
  await expect(editorOf(page).locator('textarea')).toHaveCount(0)
  expect(sent).toEqual([])
})

test('копирование только по нажатию и верный черновик с историей после отказа при замене', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { document.body.dataset.copied = text } },
    })
  })
  await page.goto('/')
  const editor = await loadArt(page, drawing('face-unsigned'))
  await clickDrawing(page, 'Левый глаз', 132, 196)
  await editor.getByLabel('Имя персонажа').fill('До замены')
  const prompt = await editor.getByLabel('Промпт для агента').inputValue()
  expect(prompt).toContain('Сохраните уже работающие роли eye-left')
  expect(await page.locator('body').getAttribute('data-copied')).toBeNull()
  await command(editor, 'Скопировать промпт').click()
  await expect(editor).toContainText('Промпт скопирован')
  expect(await page.locator('body').getAttribute('data-copied')).toEqual(prompt)
  await uploadAgain(page, editor, 'blocked')
  const blocked = page.getByRole('dialog', { name: 'Проверка SVG' })
  await expect(blocked).toBeVisible()
  await expect(editor).toHaveCount(0)
  await expect(blocked.locator('img')).toHaveCount(0)
  await expect(page.locator('.face-editor [data-art]')).toHaveCount(0)
  await expect(btn(page, 'Применить')).toHaveCount(0)
  await command(blocked, 'Вернуться к черновику').click()
  await expect(editor.getByLabel('Имя персонажа')).toHaveValue('До замены')
  await expect(editor.getByLabel('Источник — Левый глаз')).toHaveValue('linked')
  await command(editor, 'Отменить действие').click()
  await expect(editor.getByLabel('Источник — Левый глаз')).toHaveValue('missing')
  await dropSvg(page, 'blocked')
  await expect(blocked).toBeVisible()
  await dropSvg(page, 'aliases')
  await expect(editor.locator('.svg-report')).toContainText('Готово')
  await expect(editor.locator('.comparison img')).toHaveCount(0)
  await expect(part(editor, 'eye-left').locator('> g')).toHaveAttribute('data-svg-path', '0.1')
})

test('первая локальная загрузка не захватывает появившуюся в соседней вкладке сцену', async ({ context, page, obs }) => {
  await page.goto('/')
  const writes: string[] = []
  page.on('request', request => {
    if (request.url().endsWith('/_mur/character')) writes.push(request.method())
  })
  const editor = await loadArt(page, drawing())
  const owner = await context.newPage()
  await owner.goto('/')
  await connectOutput(owner, obs)
  await command(editor, 'Применить').click()
  await expect(editor.getByRole('alert')).toContainText('другой вкладке')
  await expect(editor.locator('textarea')).toHaveCount(0)
  await btn(owner, 'Выбрать персонажа').click()
  await btn(owner, 'Панда').click()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'panda')
  expect(writes).toEqual([])
  await owner.close()
})

test('сохранённые правила переживают промежуточную замену без нужного слоя, ошибка сохранения не меняет эфир', async ({
  page, obs, baseURL, request,
}) => {
  await page.goto('/')
  await connectOutput(page, obs)
  const editor = await loadArt(page, drawing())
  await command(editor, 'Реакции').click()
  const rules = page.getByRole('dialog', { name: 'Реакции', exact: true })
  await rules.locator('input[type=file]').setInputFiles('docs/examples/ears-wink.json')
  await expect(rules.getByLabel('Слой', { exact: true })).toHaveValue('ears')
  await command(rules, 'В черновик').click()
  await editor.getByLabel('Другие позы').selectOption({ label: 'В покое' })
  await command(editor, 'Подмигнуть слева').click()
  const ears = editor.locator('[data-layer=ears]')
  await expect(ears).toHaveAttribute('transform', /rotate\(/)
  await expect(ears).not.toHaveAttribute('transform')
  await expect(part(editor, 'lid-left')).toBeVisible()
  await expect(part(editor, 'eye-left')).toBeHidden()
  await editor.getByLabel('Другие позы').selectOption({ label: 'В покое' })
  await expect(part(editor, 'eye-left')).toBeVisible()
  await expect(part(editor, 'lid-left')).toBeHidden()
  const send = () => page.waitForRequest(item => item.url().endsWith('/_mur/character'))
  const first = send()
  await command(editor, 'Применить').click()
  const saved = await first
  const hero = saved.postDataJSON().character
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '1')
  expect(hero.rules).toMatchObject([{ on: 'wink', target: 'ears' }])
  const submit = async (svgFace: unknown, expected = 1) => {
    const response = await request.post('/_mur/character', {
      headers: {
        'X-Murstudio': 'panel', 'X-Murstudio-Access': saved.headers()['x-murstudio-access'],
        'Sec-Fetch-Site': 'same-origin', Origin: baseURL!, Referer: baseURL + '/',
      },
      data: { action: 'save', expected, character: { ...hero, svgFace } },
    })
    return response.status()
  }
  const face = hero.svgFace
  expect(await submit({ ...face, bindings: {} })).toBe(400)
  expect(await submit({ ...face, bindings: { ...face.bindings, mouth: [[511, 0]] } })).toBe(400)
  expect(await submit({ ...face, bindings: { ...face.bindings, mouth: face.bindings['eye-left'] } })).toBe(400)
  expect(await submit({ ...face, pupilRange: 1.01 })).toBe(400)
  expect(await submit({ ...face, mouth: { ...face.mouth, color: 'url(#bad)' } })).toBe(400)
  expect(await submit(face, 0)).toBe(400)
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '1')
  await dropSvg(page, 'face-simple')
  await expect(editor).toContainText('пропущено правил — 1')
  await expect(editor.locator('.comparison img')).toHaveCount(2)
  await uploadAgain(page, editor, 'face', true)
  await expect(editor).not.toContainText('пропущено правил')
  await expect(command(editor, 'Реакции')).toContainText('1')
  await editor.getByLabel('Имя персонажа').fill('Снова с ушами')
  // Отказ на уровне fetch без записи и без искусственной ошибки консоли.
  await page.evaluate(() => {
    const original = window.fetch
    window.fetch = (input, init) => {
      if (input === '/_mur/character') {
        window.fetch = original
        return Promise.reject(new Error('OMIT_NETWORK'))
      }
      return original(input, init)
    }
  })
  await command(editor, 'Применить').click()
  await expect(editor.getByRole('alert')).toContainText('Проверьте соединение')
  await expect(editor.locator('textarea')).toHaveCount(0)
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '1')
  const retry = send()
  await command(editor, 'Применить').click()
  const changed = (await retry).postDataJSON().character
  expect(changed.rules).toEqual(hero.rules)
  expect(changed.svgFace).toEqual(face)
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '2')
  await expect(obs.locator('#cat-title')).toHaveText('Снова с ушами')
})

test('версия 1 сохраняет вид после загрузки с диска, включение слоёв только по команде', async ({ page, obs }) => {
  await page.goto('/')
  await connectOutput(page, obs)
  const editor = await loadArt(page, drawing())
  await page.route('**/_mur/character', route => {
    const body = route.request().postDataJSON()
    body.character.version = 1
    delete body.character.svgFace
    return route.continue({ postData: JSON.stringify(body) })
  }, { times: 1 })
  await command(editor, 'Применить').click()
  await expect(obs.locator('[data-art]')).toBeVisible()
  await expect(obs.locator('[data-face-role]')).toHaveCount(0)
  await expect(obs.locator('#eye-left').locator('..')).toHaveAttribute('display', 'inline')
  await page.reload()
  await expect(page.locator('.character [data-art]')).toBeVisible()
  await btn(page, 'Выбрать персонажа').click()
  await btn(page, 'Настроить лицо').click()
  await expect(editor.locator('[data-face-role]')).toHaveCount(0)
  await command(editor, 'Слои SVG · Подготовить мимику').click()
  await expect(part(editor, 'eye-left')).toHaveCount(1)
  await expect(obs.locator('[data-face-role]')).toHaveCount(0)
  await command(editor, 'Отменить действие').click()
  await expect(editor.locator('[data-face-role]')).toHaveCount(0)
  await command(editor, 'Слои SVG · Подготовить мимику').click()
  await command(editor, 'Применить').click()
  await expect(obs.locator('[data-face-role]')).toHaveCount(11)
})

test('на узком экране не теряются позы, клики и действия исправления', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const editor = await loadArt(page, drawing('face-unsigned'))
  const overflow = () => editor.evaluate(node => node.scrollWidth - node.clientWidth)
  expect(await overflow()).toBeLessThanOrEqual(1)
  await snapshot(page, 'narrow-svg')
  await command(editor, 'Показать пару 1').click()
  await command(editor, 'Подтвердить пару').click()
  await command(editor, 'Показать рот').click()
  await expect(editor.locator('[data-highlight] rect')).toHaveCount(2)
  await expect(command(editor, 'Применить')).toBeDisabled()
  await command(editor, 'Подтвердить рот').click()
  await command(editor, 'Подмигнуть справа').click()
  await snapshot(page, 'narrow-wink')
  await page.setViewportSize({ width: 1024, height: 720 })
  await command(editor, 'Открыть рот').click()
  expect(await overflow()).toBeLessThanOrEqual(1)
  await snapshot(page, 'tablet-mouth')
  await page.setViewportSize({ width: 360, height: 740 })
  await dropSvg(page, 'blocked')
  const report = page.getByRole('dialog', { name: 'Проверка SVG' })
  await expect(report).toBeVisible()
  expect(await report.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
  await snapshot(page, 'narrow-blocked')
  await command(report, 'Вернуться к черновику').click()
  await command(editor, 'Применить').click()
  await expect(editor).toHaveCount(0)
})
