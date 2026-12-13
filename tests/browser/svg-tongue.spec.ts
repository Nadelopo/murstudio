import { loadArt } from './art'
import { expect, test } from './connected'
import { command, raster } from './svg-face'

test('при открытии рта реакция сдвигает язык внутри изначально прозрачного варианта', async ({ page }) => {
  await page.goto('/')
  const editor = await loadArt(page, {
    name: 'face.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <g id="eye-left"><circle cx="30" cy="40" r="9"/></g>
      <g id="eye-right"><circle cx="70" cy="40" r="9"/></g>
      <g id="mouth"><path d="M40 60h20" stroke="black"/></g>
      <g id="mouth-open" opacity="0">
        <circle cx="50" cy="74" r="14"/>
        <g id="tongue"><circle cx="50" cy="74" r="3" fill="red"/></g>
      </g>
    </svg>`),
  })
  await command(editor, 'Реакции').click()
  const dialog = page.getByRole('dialog', { name: 'Реакции', exact: true })
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'tongue.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ on: 'mouthOpen', target: 'tongue', mode: 'continuous', action: 'move', x: 50, y: 0 })),
  })
  await expect(dialog.getByLabel('Слой', { exact: true })).toHaveValue('tongue')
  await command(dialog, 'В черновик').click()
  await command(editor, 'Открыть рот').click()

  // 50 единиц сцены при масштабе 625 / 100 сдвигают язык на 8 единиц рисунка.
  await expect.poll(() => raster(editor, [[50, 74], [58, 74]])).toEqual([[0, 0, 0, 255], [255, 0, 0, 255]])
  await editor.getByLabel('Другие позы').selectOption({ label: 'В покое' })
  await expect(editor.locator('[data-layer=tongue]')).toBeHidden()
})
