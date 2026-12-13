import type { CDPSession, Page } from '@playwright/test'
import { btn, expect, test } from './connected'
import { loadArt } from './art'
import { command, drawing } from './svg-face'

const cycles = Number(process.env.MUR_SVG_CYCLES ?? 5)
const seconds = Number(process.env.MUR_SVG_SECONDS ?? 3)

async function counters(session: CDPSession) {
  const { metrics } = await session.send('Performance.getMetrics')
  return Object.fromEntries(metrics.map(item => [item.name, item.value]))
}

async function sample(page: Page, session: CDPSession) {
  // Одинаковое демо и видимая сцена. Пропускаем начальные измерения и
  // считаем только кадры с фактическим изменением положения головы.
  await page.evaluate(() => new Promise<void>(resolve => {
    const start = performance.now()
    const warm = () => {
      if (performance.now() - start > 1000) {
        resolve()
      } else {
        requestAnimationFrame(warm)
      }
    }
    warm()
  }))
  const before = await counters(session)
  const result = await page.locator('.character > #cat').evaluate((node, duration) => new Promise<{
    frames: number
    fps: number
    median: number
    p95: number
    replacements: number
  }>(resolve => {
    const start = performance.now()
    const frames: number[] = []
    let replacements = 0
    const observer = new MutationObserver(list => {
      if (list.some(change => change.type === 'childList')) {
        replacements++
      }
      if (list.some(change => change.type === 'attributes')) {
        frames.push(performance.now())
      }
    })
    observer.observe(node.querySelector('#head')!, { attributeFilter: ['transform'] })
    observer.observe(node.querySelector('[data-art]')!, { childList: true, subtree: true })
    const check = () => {
      if (performance.now() - start < duration) {
        requestAnimationFrame(check)
        return
      }
      observer.disconnect()
      const intervals = frames.slice(1).map((value, i) => value - frames[i]).sort((a, b) => a - b)
      const quantile = (p: number) => +intervals[Math.floor(intervals.length * p)].toFixed(2)
      const fps = 1000 * (frames.length - 1) / (frames.at(-1)! - frames[0])
      resolve({ frames: frames.length, fps: +fps.toFixed(2), median: quantile(.5), p95: quantile(.95), replacements })
    }
    requestAnimationFrame(check)
  }), seconds * 1000)
  const after = await counters(session)
  const perFrame = (name: string) => +((after[name] - before[name]) * 1000 / result.frames).toFixed(3)
  expect(result.frames).toBeGreaterThan(5)
  expect(result.replacements).toBe(0)
  return { ...result, scriptMs: perFrame('ScriptDuration'), mainThreadMs: perFrame('TaskDuration') }
}

async function retained(page: Page, session: CDPSession) {
  await session.send('HeapProfiler.collectGarbage')
  const { Nodes, JSEventListeners, Documents, JSHeapUsedSize } = await counters(session)
  const counts = await page.locator('.character > #cat').evaluate(root => ({
    scene: root.querySelectorAll('*').length,
    vectors: root.querySelectorAll('svg[data-art]').length,
    roles: root.querySelectorAll('[data-face-role]').length,
    clips: root.querySelectorAll('clipPath').length,
    unique: new Set([...root.querySelectorAll('[id]')].map(node => node.id)).size === root.querySelectorAll('[id]').length,
  }))
  return { ...counts, Nodes, JSEventListeners, Documents, heapKiB: Math.round(JSHeapUsedSize / 1024) }
}

test('одинаковый SVG до и после подключения мимики, повторная смена героя и число слушателей', async ({ page }) => {
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 5000 || !Number.isFinite(seconds) || seconds < 1 || seconds > 600) {
    throw new Error('Проверьте параметры прогона SVG')
  }
  test.setTimeout(45000 + seconds * 3000 + cycles * 1500)
  const session = await page.context().newCDPSession(page)
  await session.send('Performance.enable')
  await page.goto('/')
  await btn(page, 'Мимика').click()
  const scene = page.locator('.character > #cat')
  const editor = await loadArt(page, drawing())
  // Версия 1 в изолированном хранилище. Стандартные черты выключены,
  // чтобы при обоих замерах видеть только исходный рисунок.
  await page.route('**/_mur/character', route => {
    const body = route.request().postDataJSON()
    const hero = body.character
    hero.version = 1
    delete hero.svgFace
    for (const key of ['left', 'right', 'mouth']) {
      hero.face[key].enabled = false
    }
    return route.continue({ postData: JSON.stringify(body) })
  }, { times: 1 })
  await command(editor, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await expect(scene.locator('[data-art]')).toBeVisible()
  await expect(scene.locator('[data-face-role]')).toHaveCount(0)
  const before = await sample(page, session)
  await btn(page, 'Выбрать персонажа').click()
  await btn(page, 'Настроить лицо').click()
  await command(editor, 'Слои SVG · Подготовить мимику').click()
  await command(editor, 'Применить').click()
  await expect(scene.locator('[data-face-role]')).toHaveCount(11)
  const after = await sample(page, session)
  const gallery = page.locator('.gallery')
  const select = page.locator('.character-toggle')
  const preset = command(gallery, 'Панда')
  const custom = gallery.locator('.select-art')
  async function switchBack() {
    await select.click()
    await preset.click()
    await expect(scene).toHaveAttribute('data-character', 'panda')
    await expect(scene.locator('[data-face-role]')).toHaveCount(0)
    await select.click()
    await custom.click()
    await expect(scene).toHaveAttribute('data-character', 'custom')
    await expect(gallery).toBeHidden()
  }
  for (let i = 0; i < 3; i++) {
    await switchBack()
  }
  const first = await retained(page, session)
  const samples = [first]
  for (let index = 1; index <= cycles; index++) {
    await switchBack()
    if (index % Math.ceil(cycles / 4) === 0 || index === cycles) {
      samples.push(await retained(page, session))
    }
  }
  const report = { seconds, before, after, switches: cycles * 2, samples }
  console.info('Кадры и смена SVG', JSON.stringify(report))
  await test.info().attach('svg-performance', { body: JSON.stringify(report, null, 2), contentType: 'application/json' })
  for (const sample of samples) {
    expect(sample).toMatchObject({ scene: first.scene, vectors: 1, roles: 11, clips: first.clips, unique: true })
  }
  expect(samples.at(-1)!.JSEventListeners).toBeLessThanOrEqual(first.JSEventListeners + 4)
  await session.detach()
})
