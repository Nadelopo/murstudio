import type { Page } from '@playwright/test'
import { expect, test } from './fixture'
import { button, canvasPixels } from './synthetic-camera'

function denyMedia() {
  Object.defineProperties(navigator.mediaDevices, {
    enumerateDevices: { configurable: true, value: async () => [] },
    getUserMedia: {
      configurable: true,
      value: () => {
        console.error('Попытка захвата устройства в режиме Демо')
        throw new Error('В тесте запрещены реальные устройства')
      },
    },
  })
}

async function checkScene(viewer: Page) {
  await expect(viewer.locator('#app.output > svg#cat:only-child')).toBeAttached()
  await expect(viewer.locator('#decoration, button, dialog, input, select, video, [role="status"]')).toHaveCount(0)
  for (const selector of ['html', 'body', '#app', '#cat']) {
    await expect(viewer.locator(selector)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(viewer.locator(selector)).toHaveCSS('background-image', 'none')
  }
}

async function checkDrawnFace(viewer: Page) {
  await expect(viewer.locator('#features')).toHaveAttribute('display', 'inline')
  await expect(viewer.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
  expect(await canvasPixels(viewer)).toMatchObject({ opaque: 0, feather: 0 })
}

async function checkBlank(viewer: Page) {
  await expect(viewer.locator('#cat')).toBeHidden()
  expect(await canvasPixels(viewer)).toMatchObject({ opaque: 0, feather: 0 })
}

async function checkMotion(viewer: Page, neutral: string | null, cutout: boolean) {
  // Считаем только позы после истечения срока жизни последнего кадра (300 мс).
  const first = Date.now()
  const poses = new Set<string>()
  await expect.poll(async () => {
    if (Date.now() - first < 500) {
      return false
    }

    const { pose, masked } = await viewer.evaluate(() => ({
      pose: document.querySelector('#head')?.getAttribute('transform'),
      masked: document.querySelector('#inserts')?.getAttribute('visibility') === 'visible',
    }))
    if (pose && pose !== neutral && masked === cutout) {
      poses.add(pose)
      return poses.size > 1
    }

    return false
  }, { intervals: [100, 200, 300] }).toBe(true)
  await expect(viewer.locator('#cat')).toBeVisible()
}

async function selectCharacter(editor: Page, name: string) {
  await button(editor, 'Выбрать персонажа').click()
  await button(editor, name).click()
}

async function output(editor: Page, enabled: boolean) {
  await button(editor, 'Вывод в OBS').click()
  const dialog = editor.getByRole('dialog')
  await dialog.getByRole('button', { name: enabled ? 'Включить вывод' : 'Остановить вывод', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 20000 })
  await expect(editor.locator('main')).toHaveAttribute('data-streaming', String(enabled))
}

test('вывод в OBS продолжает Демо после закрытия панели и принимает команды новой вкладки', async ({
  browser, baseURL, page, context,
}) => {
  test.setTimeout(90000)
  const isolated = await browser.newContext({ baseURL, permissions: [], serviceWorkers: 'block' })
  const issues: string[] = []
  let editor = page
  let started = false

  try {
    await context.addInitScript(denyMedia)
    await isolated.addInitScript(denyMedia)
    await isolated.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === baseURL || url.protocol === 'data:' || url.protocol === 'blob:') {
        return route.continue()
      }

      issues.push(url.href)
      return route.abort('blockedbyclient')
    })
    const viewer = await isolated.newPage()
    await viewer.setViewportSize({ width: 1080, height: 1080 })
    viewer.on('pageerror', error => issues.push(error.message))
    for (const channel of [context, isolated]) {
      channel.on('console', message => {
        if (message.type() === 'error') {
          issues.push(message.text())
        }
      })
    }

    await editor.goto('/')
    await viewer.goto('/obs')
    await checkScene(viewer)
    await checkBlank(viewer)
    const neutral = await viewer.locator('#head').getAttribute('transform')
    const documentStart = await viewer.evaluate(() => performance.timeOrigin)

    await button(editor, 'Живое лицо').click()
    await selectCharacter(editor, 'Картошка')
    await expect(editor.locator('main')).toHaveAttribute('data-source', 'demo')
    await expect(editor.locator('#inserts')).toHaveAttribute('visibility', 'visible')
    await checkBlank(viewer)

    await button(editor, 'Вывод в OBS').click()
    await expect(editor.getByRole('dialog')).toContainText('Замените URL')
    await editor.getByText('Совместимость со старым /obs').click()
    await button(editor, 'Использовать открытый /obs').click()
    await expect(editor.getByLabel('Адрес для OBS')).toHaveValue(viewer.url())
    await button(editor, 'Закрыть').click()
    started = true
    await output(editor, true)
    await expect(viewer.locator('#cat')).toHaveAttribute('data-character', 'potato')
    await checkScene(viewer)
    await checkMotion(viewer, neutral, true)
    await expect(viewer.locator('#features')).toHaveAttribute('display', 'none')
    expect((await canvasPixels(viewer)).centers).toEqual([255, 255, 255])
    await viewer.screenshot({ omitBackground: true, path: test.info().outputPath('transparent.png') })

    await editor.close()
    expect(context.pages()).toHaveLength(0)
    await checkMotion(viewer, neutral, true)
    await expect(viewer.locator('#cat')).toHaveAttribute('data-character', 'potato')
    expect((await canvasPixels(viewer)).centers).toEqual([255, 255, 255])

    editor = await context.newPage()
    await editor.goto('/')
    await expect(editor.locator('main')).toHaveAttribute('data-streaming', 'true')
    await expect(editor.locator('main')).toHaveAttribute('data-mode', 'cutout')
    await expect(editor.locator('main')).toHaveAttribute('data-source', 'demo')
    await selectCharacter(editor, 'Акула')
    await expect(viewer.locator('#cat')).toHaveAttribute('data-character', 'shark')
    await expect(viewer.locator('#inserts')).toHaveAttribute('visibility', 'visible')
    await button(editor, 'Мимика').click()
    await checkDrawnFace(viewer)
    await checkMotion(viewer, neutral, false)
    await checkDrawnFace(viewer)

    await output(editor, false)
    started = false
    await checkBlank(viewer)
    await checkScene(viewer)
    expect(await viewer.evaluate(() => performance.timeOrigin)).toBe(documentStart)
    expect(issues).toEqual([])
  } finally {
    try {
      if (started) {
        if (editor.isClosed()) {
          editor = await context.newPage()
        }
        await editor.goto('/')
        const active = editor.locator('main[data-streaming="true"]')
        await active.waitFor({ timeout: 4000 }).catch(() => {})
        if (await active.isVisible()) {
          await output(editor, false)
        }
      }
    } finally {
      await isolated.close()
    }
  }
})
