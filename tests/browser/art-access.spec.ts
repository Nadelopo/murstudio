import { btn, connectOutput, expect, test } from './connected'
import { loadArt } from './art'

test('ресурс сцены защищён текущей ролью и ревизией, у открытого вывода и телефона нет прав', async ({
  page, obs, browser, request, baseURL,
}) => {
  let owner = ''
  let viewer = ''
  page.on('request', event => {
    if (event.url().endsWith('/_mur/panel')) {
      owner = event.headers()['x-murstudio-access'] ?? ''
    }
  })
  obs.on('request', event => {
    if (event.url().endsWith('/_mur/view')) {
      viewer = event.headers()['x-murstudio-access'] ?? ''
    }
  })
  await page.goto('/')
  await connectOutput(page, obs)
  const open = await browser.newPage({ baseURL, serviceWorkers: 'block' })
  await open.goto('/obs')
  const editor = await loadArt(page)
  await editor.getByLabel('Имя персонажа').fill('Кит\u2028Рисунок')
  const save = page.waitForRequest(event => event.url().endsWith('/_mur/character'))
  await btn(page, 'Применить').click()
  const draft = (await save).postDataJSON()
  await expect(editor).toHaveCount(0)
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '1')
  await expect(obs.locator('#cat')).toBeVisible()
  await expect(obs.locator('#cat-title')).toHaveText('Кит Рисунок')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await obs.route('**/_mur/view', async route => {
    await gate
    await route.continue()
  }, { times: 1 })
  const waiting = obs.waitForRequest(item => item.url().endsWith('/_mur/view'))
  await obs.reload()
  await waiting
  try {
    await expect(obs.locator('#cat')).toBeHidden()
  } finally {
    release()
  }
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'custom')
  await expect(obs.locator('#cat')).toBeVisible()
  expect(!!owner && !!viewer && owner !== viewer).toBe(true)
  await expect(open.locator('[data-art]')).toHaveCount(0)
  await expect(open.locator('#cat')).toBeHidden()

  const post = async (token: string, data: unknown, from = '/') => {
    const response = await request.post('/_mur/character', {
      headers: {
        'X-Murstudio': 'panel', ...(token && { 'X-Murstudio-Access': token }),
        'Sec-Fetch-Site': 'same-origin', Origin: baseURL!, Referer: baseURL + from,
      },
      data,
    })
    return response.status()
  }
  expect(await post('', draft)).toBe(403)
  expect(await post(viewer, draft)).toBe(403)
  expect(await post(owner, draft, '/obs')).toBe(403)
  expect(await post(owner, draft)).toBe(400)
  const corrupted = structuredClone(draft)
  corrupted.expected = 1
  corrupted.character.layers[0].data = 'data:image/png;base64,AAAA'
  expect(await post(owner, corrupted)).toBe(400)
  expect(await post(owner, { ...draft, expected: 1, character: { ...draft.character, extra: true } })).toBe(400)
  expect((await request.get('/_mur/view', {
    headers: { 'X-Murstudio-Access': owner, 'Sec-Fetch-Site': 'same-origin', Referer: baseURL + '/obs' },
  })).status()).toBe(403)
  await expect(obs.locator('#cat')).toHaveAttribute('data-art-revision', '1')
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Отозвать ссылку').click()
  await btn(page, 'Отозвать').click()
  await expect(obs.locator('#cat')).toBeHidden()
  await expect(obs.locator('[data-art]')).toHaveCount(0)
  const old = owner
  await page.reload()
  await expect(page.locator('#cat')).toHaveAttribute('data-character', 'custom')
  expect(await post(old, { action: 'delete', expected: 1 })).toBe(403)
  await expect(open.locator('[data-art]')).toHaveCount(0)
  await open.close()
})

test('применение старого черновика не забирает права у другой вкладки', async ({ context, page, obs }) => {
  await page.goto('/')
  await connectOutput(page, obs)
  const editor = await loadArt(page)
  const next = await context.newPage()
  await next.goto('/')
  await btn(next, 'Вывод в OBS').click()
  const modal = next.getByRole('dialog')
  await expect(modal).toContainText('Источник подключён')
  await btn(page, 'Применить').click()
  await expect(editor.getByRole('alert')).toContainText('Сеанс управления')
  await expect(modal).toContainText('Источник подключён')
  await btn(next, 'Закрыть').click()
  await btn(next, 'Выбрать персонажа').click()
  await btn(next, 'Панда').click()
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'panda')
  await next.close()
})
