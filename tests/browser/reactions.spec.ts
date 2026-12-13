import { readFileSync } from 'node:fs'
import type { Locator, Page } from '@playwright/test'
import { btn, connectOutput, expect, test } from './connected'
import { loadArt, loadArtWithStandardFace, whale } from './art'
import { inspectCamera, show, syntheticCamera } from './synthetic-camera'
import type { SceneFrame } from '../../src/obs/protocol'

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Реакции', exact: true })
const json = (page: Page) => dialog(page).locator('input[type=file]')
const rule = (name: string) => JSON.parse(readFileSync('docs/examples/' + name + '.json', 'utf8'))
const rabbit = {
  name: 'Заяц.svg', mimeType: 'image/svg+xml', buffer: readFileSync('docs/examples/rabbit.svg'),
}

async function load(page: Page, data: unknown) {
  await json(page).setInputFiles({
    name: 'rules.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  })
}

async function open(page: Page) {
  await btn(page, 'Выбрать персонажа').click()
  await page.locator('.gallery').getByRole('button', { name: 'Реакции' }).click()
  await expect(dialog(page)).toBeVisible()
}

async function apply(page: Page) {
  await btn(page, 'Применить реакции').click()
  await expect(dialog(page)).toHaveCount(0)
}

type Meter = typeof window & {
  turns: {
    voice: boolean
    shout: boolean
    at: number[]
    peak: number
    others: number
    angles: Record<string, number>
  }
}

// Сверяем заданную фоновым движком фазу в одном и том же пакете SSE.
// Из потока не сохраняем ни ключей, ни рисунка, ни настроек устройств.
function monitor(page: Page) {
  return page.addInitScript(() => {
    const turns: Meter['turns'] = { voice: false, shout: false, at: [], peak: 0, others: 0, angles: {} }
    Object.assign(window, { turns })
    let last = 0
    const dispatch = EventTarget.prototype.dispatchEvent
    EventTarget.prototype.dispatchEvent = new Proxy(dispatch, {
      apply(target, self, args) {
        const result = Reflect.apply(target, self, args)
        const event = args[0]
        if (event instanceof MessageEvent && ['packet', 'frame'].includes(event.type)) {
          const data = JSON.parse(event.data)
          const frame: SceneFrame = data.frame ?? data
          const reactions = frame.reactions
          if (!reactions) return result

          turns.voice ||= reactions.speech > .2
          turns.shout ||= reactions.shout === 1
          const angle = reactions.effects.find(effect => effect.target === 'ears')?.degrees ?? 0
          if (angle > 0) {
            if (!last) turns.at.push(frame.captured)
            turns.angles[frame.captured] = angle
            const group = document.querySelector('[data-layer=ears]')
            const rendered = Number(group?.getAttribute('transform')?.match(/rotate\(([^)]+)\)/)?.[1])
            turns.peak = Math.max(turns.peak, rendered)
            turns.others += document.querySelectorAll('[data-layer]:not([data-layer=ears])[transform]').length
          }
          last = angle
        }
        return result
      },
    })
  })
}

test.beforeEach(() => test.setTimeout(75000))

test('пример shout в JSON поворачивает уши, студия и OBS получают одну фазу и работают без панели', async ({
  page, context, obs, baseURL,
}) => {
  await monitor(page)
  await monitor(obs)
  await page.goto('/')
  const url = await connectOutput(page, obs)
  const editor = await loadArtWithStandardFace(page, rabbit)
  await editor.getByRole('button', { name: 'Реакции' }).click()
  const modal = dialog(page)
  const input = modal.getByLabel('Событие', { exact: true })
  const sample = rule('ears-shout')
  await load(page, sample)
  await expect(input).toHaveValue('shout')
  const download = page.waitForEvent('download')
  await btn(page, 'Экспорт JSON').click()
  const file = await download
  expect(JSON.parse(readFileSync(await file.path(), 'utf8'))).toEqual([sample])
  expect(file.suggestedFilename()).toBe('reactions.json')
  await load(page, { ...sample, target: 'tail' })
  await expect(modal.getByRole('alert')).toContainText('нет слоя «tail»')
  expect(await input.inputValue()).toBe('shout')
  await expect(obs.locator('[data-layer]')).toHaveCount(0)
  await load(page, [sample, { ...sample, onclick: 'document.body.dataset.bad=1' }])
  await expect(modal.getByRole('alert')).toContainText('Лишнее поле')
  await load(page, sample)
  await expect(modal.getByRole('alert')).toHaveCount(0)
  await btn(page, 'Проверить реакцию').click()
  const ears = modal.locator('[data-layer=ears]')
  await expect.poll(async () => Number((await ears.getAttribute('transform'))?.match(/rotate\(([^)]+)\)/)?.[1]),
    { intervals: [20, 35, 40] }).toBeGreaterThan(12)
  await page.screenshot({ path: test.info().outputPath('reactions.png'), animations: 'disabled' })
  await expect(modal.locator('svg[data-art]')).toHaveAttribute('overflow', 'visible')
  await expect.poll(() => ears.getAttribute('transform')).toBeNull()
  expect(await modal.locator('svg[data-art]').getAttribute('overflow')).toBeNull()
  await expect(obs.locator('[data-layer]')).toHaveCount(0)
  await btn(page, 'В черновик').click()
  await editor.getByRole('button', { name: 'Применить', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(obs.locator('[data-layer=ears]')).toBeVisible()
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Включить вывод').click()
  await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true', { timeout: 20000 })
  await obs.waitForFunction(() => (window as Meter).turns.peak > 10, null, { timeout: 13000 })
  await expect.poll(() => obs.locator('[data-layer=ears]').getAttribute('transform')).toBeNull()
  const preview = await page.evaluate(() => (window as Meter).turns)
  const live = await obs.evaluate(() => (window as Meter).turns)
  for (const audit of [preview, live]) {
    expect(audit).toMatchObject({ voice: true, shout: true, others: 0 })
    expect(audit.at).toHaveLength(1)
    expect(audit.peak).toBeGreaterThan(10)
    expect(audit.peak).toBeLessThanOrEqual(14)
  }
  expect(live.angles).toEqual(preview.angles)
  await page.close()
  await obs.waitForFunction(() => (window as Meter).turns.at.length === 2, null, { timeout: 13000 })
  const back = await context.newPage()
  await back.goto(baseURL!)
  await expect(back.locator('main')).toHaveAttribute('data-streaming', 'true')
  await btn(back, 'Вывод в OBS').click()
  expect(await back.getByLabel('Адрес для OBS').inputValue() === url).toBe(true)
  await btn(back, 'Остановить вывод').click()
  await expect(obs.locator('#cat')).toBeHidden()
  expect(await obs.locator('[data-layer=ears]').getAttribute('transform')).toBeNull()
  await back.close()
})

async function freshRotation(layer: Locator) {
  await expect.poll(async () => Math.abs(Number((await layer.getAttribute('transform'))?.match(/rotate\(([^)]+)\)/)?.[1]))).toBeGreaterThan(4)
}

test('уровень улыбки с камеры двигает два слоя, пустой набор и плохой импорт не ломают сцену', async ({ page, obs }) => {
  await syntheticCamera(page)
  await page.goto('/')
  await connectOutput(page, obs)
  await btn(page, 'Мимика').click()
  await btn(page, 'Включить камеру').click()
  await expect(btn(page, 'Калибровать')).toBeEnabled({ timeout: 15000 })
  const editor = await loadArtWithStandardFace(page, rabbit)
  await btn(page, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await open(page)
  await load(page, rule('smile'))
  await expect(dialog(page).getByLabel('Событие', { exact: true })).toHaveValue('smile')
  await apply(page)
  const layer = page.locator('.character [data-layer=ears]')
  await show(page, 5)
  await freshRotation(layer)
  await expect(page.locator('.character [data-layer=scarf]')).toHaveAttribute('transform', /translate/)
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '2')
  await open(page)
  await load(page, { ...rule('ears-shout'), target: 'missing' })
  await expect(dialog(page).getByRole('alert')).toContainText('missing')
  await freshRotation(layer)
  await btn(page, 'Отмена').click()
  await btn(page, 'Закрыть').click()
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '2')
  await open(page)
  await load(page, [])
  await expect(btn(page, 'Добавить правило')).toBeVisible()
  await apply(page)
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '3')
  expect(await layer.getAttribute('transform')).toBeNull()
  expect((await inspectCamera(page)).workers).toBe(1)
  await btn(page, 'Выключить камеру').click()
})

test('настройка правил с панели для встроенного персонажа и плоского PNG, мобильные размеры', async ({ page, obs }) => {
  await page.goto('/')
  await connectOutput(page, obs)
  await open(page)
  await btn(page, 'Добавить правило').click()
  const modal = dialog(page)
  const event = modal.getByLabel('Событие', { exact: true })
  await event.selectOption('speech')
  await expect(modal.getByLabel('Слой', { exact: true }).locator('option')).toHaveCount(1)
  await btn(page, 'По уровню').click()
  await modal.getByLabel('Действие', { exact: true }).selectOption('scale')
  await modal.getByLabel('Масштаб', { exact: true }).fill('1.10')
  await modal.getByLabel('Масштаб', { exact: true }).press('Enter')
  await btn(page, 'Добавить правило').click()
  await event.selectOption('wink')
  await btn(page, 'Удалить правило').click()
  await apply(page)
  const hero = page.locator('.character #reaction-hero')
  await expect(hero).toHaveAttribute('transform', /scale\(1\./)
  await page.reload()
  await expect(hero).toHaveAttribute('transform', /scale\(1\./)
  await btn(page, 'Выбрать персонажа').click()
  await btn(page, 'Картошка').click()
  // В приватной сцене смена героя завершается после записи на сервере.
  await expect(page.locator('.character > #cat')).toHaveAttribute('data-character', 'potato')
  expect(await hero.getAttribute('transform')).toBeNull()
  await btn(page, 'Выбрать персонажа').click()
  await btn(page, 'Кот').click()
  await expect(page.locator('.character > #cat')).toHaveAttribute('data-character', 'cat')
  await expect(hero).toHaveAttribute('transform', /scale\(1\./)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Включить вывод').click()
  const live = obs.locator('#reaction-hero')
  await expect(live).toHaveAttribute('transform', /scale\(1\./, { timeout: 20000 })
  const editor = await loadArt(page, whale(page))
  await btn(page, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'custom')
  expect(await live.getAttribute('transform')).toBeNull()
  await open(page)
  await load(page, rule('ears-shout'))
  await expect(dialog(page).getByRole('alert')).toContainText('нет слоя «ears»')
  await load(page, rule('hero'))
  await expect(event).toHaveValue('shout')
  await modal.getByLabel('Правило', { exact: true }).selectOption('1')
  await expect(event).toHaveValue('mouthOpen')
  for (const width of [390, 320, 740]) {
    await page.setViewportSize({ width, height: width === 740 ? 390 : 844 })
    expect(await modal.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    if (width === 390) {
      await page.screenshot({ path: test.info().outputPath('reactions-narrow.png'), animations: 'disabled' })
    }
  }
  await apply(page)
  await expect(live).toHaveAttribute('transform', /scale\(1\./)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Остановить вывод').click()
  await expect(obs.locator('#cat')).toBeHidden()
  expect(await live.getAttribute('transform')).toBeNull()
})

test('вложенный масштаб и поворот SVG не увеличивают сдвиг, нулевой масштаб безопасен', async ({ page }) => {
  await page.goto('/')
  const file = {
    name: 'Фигуры.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640">
      <g transform="scale(10) rotate(15)">
        <g id="ears"><circle cx="30" cy="24" r="5" fill="#192962"/></g>
      </g>
      <g transform="scale(0)"><g id="flat"><rect x="10" y="12" width="10" height="10"/></g></g>
    </svg>`),
  }
  const editor = await loadArtWithStandardFace(page, file)
  await editor.getByRole('button', { name: 'Реакции' }).click()
  const modal = dialog(page)
  const move = { on: 'smile', action: 'move', x: 40, y: 0 }
  await load(page, [{ ...move, target: 'ears' }, { ...move, target: 'flat' }])
  await expect(modal.getByLabel('Слой', { exact: true })).toHaveValue('ears')
  const layer = modal.locator('[data-layer=ears]')
  await layer.evaluate(node => {
    const group = node as SVGGElement
    const scale = group.ownerSVGElement!.ownerSVGElement!.getScreenCTM()!.a
    const origin = group.getBoundingClientRect()
    let max = 0
    let rise = 0
    new MutationObserver(() => {
      const current = group.getBoundingClientRect()
      max = Math.max(max, (current.x - origin.x) / scale)
      rise = Math.max(rise, Math.abs((current.y - origin.y) / scale))
      group.dataset.max = String(max)
      group.dataset.rise = String(rise)
    }).observe(group, { attributeFilter: ['transform'] })
  })
  await btn(page, 'Проверить реакцию').click()
  await expect.poll(async () => Number(await layer.getAttribute('data-max'))).toBeGreaterThan(38)
  await expect.poll(() => layer.getAttribute('transform')).toBeNull()
  expect(Number(await layer.getAttribute('data-max'))).toBeCloseTo(40, 0)
  expect(Number(await layer.getAttribute('data-rise'))).toBeLessThan(.05)
  await modal.getByLabel('Правило', { exact: true }).selectOption('1')
  await btn(page, 'Проверить реакцию').click()
  await expect(modal.locator('[data-layer=flat]')).not.toHaveAttribute('transform', /NaN|Infinity/)
  await btn(page, 'В черновик').click()
  await btn(page, 'Применить').click()
  await expect(editor).toHaveCount(0)
})

test('при выходе слоя за viewBox не проступают скрытые фрагменты рисунка', async ({ page }) => {
  await page.goto('/')
  const editor = await loadArtWithStandardFace(page, {
    name: 'Край.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 625 625">
      <g transform="translate(100 100)">
        <g id="ears"><rect x="600" y="160" width="70" height="50" fill="#00ff00"/></g>
        <rect x="628" y="300" width="70" height="50" fill="#ff00ff"/>
      </g>
    </svg>`),
  })
  await editor.getByRole('button', { name: 'Реакции' }).click()
  await load(page, { on: 'wink', action: 'move', x: 40, y: 0, target: 'ears' })
  const drawing = dialog(page).locator('svg[data-art]')
  await expect(dialog(page).getByLabel('Слой', { exact: true })).toHaveValue('ears')
  await btn(page, 'Проверить реакцию').click()
  const pixels = await drawing.evaluate(async element => {
    const node = element.querySelector('[data-layer]')!
    const limit = performance.now() + 2000
    while (Number(node.getAttribute('transform')?.match(/translate\(([^ ]+)/)?.[1] ?? 0) < 38) {
      if (performance.now() > limit) throw new Error('Слой не сдвинулся')
      await new Promise(requestAnimationFrame)
    }

    const copy = element.cloneNode(true) as SVGSVGElement
    for (const [name, value] of Object.entries({ x: 0, y: 0, width: 625, height: 625 })) {
      copy.setAttribute(name, String(value))
    }
    const markup = '<svg xmlns="http://www.w3.org/2000/svg" width="740" height="625">' +
      new XMLSerializer().serializeToString(copy) + '</svg>'
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup)
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 740
    canvas.height = 625
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data)
    return [pixel(650, 182), pixel(680, 182), pixel(650, 322)]
  })
  expect(pixels).toEqual([[0, 255, 0, 255], [0, 0, 0, 0], [0, 0, 0, 0]])
})

test('на микрофон реагирует речь и крик, автоматические веки не вызывают подмигивания', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      async value(constraints: MediaStreamConstraints) {
        if (constraints.video || !constraints.audio) throw new Error('Ожидался звуковой вход')

        const sound = new AudioContext()
        const input = sound.createOscillator()
        const gain = sound.createGain()
        const output = sound.createMediaStreamDestination()
        gain.gain.value = 0
        input.connect(gain).connect(output)
        input.start()
        await sound.resume()
        window.addEventListener('gain', event => { gain.gain.value = Number((event as CustomEvent).detail) })
        return output.stream
      },
    })
  })
  await page.goto('/')
  const editor = await loadArtWithStandardFace(page, rabbit)
  await editor.getByRole('button', { name: 'Реакции' }).click()
  await load(page, [
    rule('ears-shout'),
    { on: 'speech', mode: 'continuous', target: 'scarf', action: 'opacity', value: .4 },
    { on: 'wink', target: 'body', action: 'jump', height: 40 },
  ])
  await expect(dialog(page).getByLabel('Событие', { exact: true })).toHaveValue('shout')
  await btn(page, 'В черновик').click()
  await btn(page, 'Применить').click()
  await btn(page, 'Включить микрофон').click()
  await expect(page.locator('main')).toHaveAttribute('data-source', 'microphone')
  await page.evaluate(() => {
    for (const selector of ['[data-layer=ears]', '[data-layer=body]', '#lid-left']) {
      const group = document.querySelector(selector)!
      new MutationObserver(list => {
        for (const change of list) {
          if (group.id === 'lid-left' && group.getAttribute('visibility') === 'visible') {
            document.body.dataset.blinked = 'yes'
          } else if (group.id !== 'lid-left' && change.oldValue === null) {
            group.setAttribute('data-count', String(Number(group.getAttribute('data-count')) + 1))
          }
        }
      }).observe(group, { attributeFilter: ['transform', 'visibility'], attributeOldValue: true })
    }
  })
  const volume = (level: number) => page.evaluate(n => window.dispatchEvent(new CustomEvent('gain', { detail: n })), level)
  await volume(.05)
  const scarf = page.locator('.character [data-layer=scarf]')
  await expect(scarf).toHaveAttribute('opacity', /^0\./)
  await volume(.95)
  const ears = page.locator('.character [data-layer=ears]')
  await expect(ears).toHaveAttribute('data-count', '1')
  await expect(page.locator('body')).toHaveAttribute('data-blinked', 'yes', { timeout: 6000 })
  expect(await page.locator('.character [data-layer=body]').getAttribute('data-count')).toBeNull()
  expect(await ears.getAttribute('data-count')).toBe('1')
  await volume(0)
  await expect.poll(() => scarf.getAttribute('opacity')).toBeNull()
  await volume(.95)
  await expect(ears).toHaveAttribute('data-count', '2')
  await btn(page, 'Выключить микрофон').click()
  expect(await ears.getAttribute('transform')).toBeNull()
  expect(await scarf.getAttribute('opacity')).toBeNull()
})
