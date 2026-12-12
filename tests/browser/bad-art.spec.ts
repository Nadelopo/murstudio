import { crc32 } from 'node:zlib'
import { btn, connectOutput, expect, test } from './connected'

// Верный CRC доводит проверку до конкретного поля, даже если исходник
// оборван сразу после заголовка. Гигантские растры выделять не нужно.
function chunk(type: string, value: Buffer) {
  const buffer = Buffer.alloc(value.length + 12)
  buffer.writeUInt32BE(value.length)
  buffer.write(type, 4)
  value.copy(buffer, 8)
  buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4)
  return buffer
}

function header(width: number, height: number) {
  const size = Buffer.alloc(13)
  size.writeUInt32BE(width)
  size.writeUInt32BE(height, 4)
  size[8] = 8
  size[9] = 6
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', size)])
}

test('галерея отклоняет битый, поддельный, слишком большой и анимированный PNG без изменения эфира', async ({
  page, obs,
}) => {
  test.setTimeout(80000)
  await page.goto('/')
  await btn(page, 'Мимика').click()
  await btn(page, 'Выбрать персонажа').click()
  await btn(page, 'Картошка').click()
  await connectOutput(page, obs)
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Включить вывод').click()
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 20000 })
  await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'potato')
  const before = await obs.locator('#head').getAttribute('transform')
  await btn(page, 'Выбрать персонажа').click()

  const requests: string[] = []
  for (const client of [page, obs]) {
    client.on('request', request => {
      if (new URL(request.url()).pathname === '/_mur/character') {
        requests.push(request.method())
      }
    })
  }

  const gallery = page.locator('.gallery')
  const upload = gallery.locator('input[type=file][accept*=".png"]')
  const oversized = Buffer.alloc(6 * 1024 * 1024 + 1)
  header(1, 1).copy(oversized)
  const animated = Buffer.concat([header(1, 1), chunk('acTL', Buffer.from('0000000200000000', 'hex'))])
  const cases = [
    { name: 'truncated.png', buffer: header(1, 1), error: /повреждён/ },
    { name: 'fake.png', buffer: Buffer.from('<html><body>test</body></html>'), error: /Нужен файл PNG/ },
    { name: 'wide.png', buffer: header(4097, 1), error: /4096/ },
    { name: 'large.png', buffer: oversized, error: /6 МиБ/ },
    { name: 'pixels.png', buffer: header(2048, 2049), error: /4 194 304/ },
    { name: 'animated.png', buffer: animated, error: /Анимированный/ },
  ]

  for (const { name, buffer, error } of cases) {
    await test.step(name, async () => {
      await upload.setInputFiles({ name, mimeType: 'image/png', buffer })
      await expect(gallery.getByRole('alert')).toContainText(error)
      await expect(page.locator('main')).toHaveAttribute('data-streaming', 'true')
      await expect(page.locator('#cat')).toHaveAttribute('data-character', 'potato')
      await expect(obs.locator('#cat')).toHaveAttribute('data-character', 'potato')
      expect(requests).toEqual([])
    })
  }

  await expect.poll(() => obs.locator('#head').getAttribute('transform')).not.toBe(before)
  await btn(page, 'Закрыть').click()
  expect(requests).toEqual([])
  await btn(page, 'Вывод в OBS').click()
  await btn(page, 'Остановить вывод').click()
  await expect(obs.locator('#cat')).toBeHidden()
})
