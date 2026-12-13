import { loadArt } from './art'
import { btn, expect, test } from './connected'
import { command } from './svg-face'

test('вставки следуют за сдвигом родителя и поворотом вложенной головы', async ({ page }) => {
  await page.goto('/')
  const editor = await loadArt(page, {
    name: 'Лицо.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from(`<svg viewBox="0 0 640 625">
      <g id="avatar" transform="scale(2)">
        <g id="head">
          <circle cx="160" cy="150" r="130" fill="#ddd"/>
          <g id="eye-left"><circle cx="90" cy="100" r="22"/></g>
          <g id="eye-right"><circle cx="230" cy="100" r="22"/></g>
          <g id="mouth"><ellipse cx="160" cy="200" rx="45" ry="12"/></g>
        </g>
      </g>
    </svg>`),
  })
  await command(editor, 'Реакции').click()
  const dialog = page.getByRole('dialog', { name: 'Реакции', exact: true })
  const rules = [
    { on: 'smile', mode: 'continuous', target: 'head', action: 'rotate', degrees: 20 },
    { on: 'smile', mode: 'continuous', target: 'avatar', action: 'move', x: 50, y: 0 },
  ]
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'rules.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rules)),
  })
  await expect(dialog.getByLabel('Слой', { exact: true })).toHaveValue('head')
  await command(dialog, 'В черновик').click()

  // Координаты центра нарисованного глаза в системе вставок должны
  // сохраняться и при одновременных реакциях в обратном порядке правил.
  const eye = () => editor.locator('#cat').evaluate(root => {
    const head = root.querySelector<SVGGElement>('[data-face-role=head]')!
    const inserts = root.querySelector<SVGForeignObjectElement>('#inserts')!
    const point = new DOMPoint(90, 100).matrixTransform(head.getScreenCTM()!)
    const { x, y } = point.matrixTransform(inserts.getScreenCTM()!.inverse())
    return { x, y }
  })
  await editor.getByLabel('Другие позы').selectOption({ label: 'В покое' })
  const rest = await eye()
  await command(editor, 'Улыбнуться').click()
  await expect(editor.locator('[data-layer=avatar]')).toHaveAttribute('transform', /translate\(50 0\)/)
  await expect(editor.locator('[data-layer=head]')).toHaveAttribute('transform', /rotate\(20\)/)
  const moved = await eye()
  expect(moved.x).toBeCloseTo(rest.x, 2)
  expect(moved.y).toBeCloseTo(rest.y, 2)

  await command(editor, 'Применить').click()
  await expect(editor).toHaveCount(0)
  await btn(page, 'Выбрать персонажа').click()
  await btn(page, 'Картошка').click()
  await expect(page.locator('.character > #cat')).toHaveAttribute('data-character', 'potato')
  await expect(page.locator('.character #performer > #head')).toHaveCount(1)
})
