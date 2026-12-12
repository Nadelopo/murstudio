import { test, expect } from './fixture'

type AudioWindow = typeof window & {
  tone: {
    requests: MediaStreamConstraints[]
    tracks: MediaStreamTrack[]
    gain: GainNode
    context: AudioContext
    movements: number[]
  }
}

test('Voice — синтетический микрофон, сила речи, крик, OBS, обрыв и повторный вход', async ({ page }) => {
  const models: string[] = []
  page.context().on('request', request => {
    if (/\.(task|wasm)($|\?)/.test(request.url())) {
      models.push(request.url())
    }
  })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => {
    const host = window as AudioWindow
    const requests: MediaStreamConstraints[] = []
    const tracks: MediaStreamTrack[] = []
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      async value(constraints: MediaStreamConstraints) {
        requests.push(constraints)
        const context = new AudioContext()
        const oscillator = context.createOscillator()
        const gain = context.createGain()
        const output = context.createMediaStreamDestination()
        gain.gain.value = 0
        oscillator.connect(gain).connect(output)
        oscillator.start()
        await context.resume()
        tracks.push(...output.stream.getAudioTracks())
        host.tone = { requests, tracks, gain, context, movements: [] }
        return output.stream
      },
    })
  })
  await page.goto('/')

  const main = page.locator('main')
  const start = page.getByRole('button', { name: 'Включить микрофон' })
  const mouth = page.locator('#mouth-opening')
  const height = () => mouth.evaluate(el => el.getAttribute('display') === 'none'
    ? 0
    : (el as SVGGraphicsElement).getBBox().height)
  const volume = (value: number) => page.evaluate(level => {
    (window as AudioWindow).tone.gain.gain.value = level
  }, value)
  const audioOnly = { audio: true, video: false }
  await start.click()
  await expect(main).toHaveAttribute('data-source', 'microphone')
  await expect(mouth).toHaveAttribute('display', 'none')

  // Запоминаем даже короткие смещения, которые может пропустить опрос из Node.
  await page.locator('#performer').evaluate(el => {
    const { movements } = (window as AudioWindow).tone
    const observer = new MutationObserver(() => {
      const { e, f } = (el as SVGGElement).transform.baseVal.getItem(0).matrix
      if (e || f) {
        movements.push(performance.now())
      }
    })
    observer.observe(el, { attributes: true, attributeFilter: ['transform'] })
  })
  await volume(0.025)
  await expect(mouth).toHaveAttribute('display', 'inline')
  await expect.poll(height).toBeGreaterThan(20)
  expect(await height()).toBeLessThan(50)

  await page.keyboard.press('f')
  await expect(main).toHaveAttribute('data-obs', 'true')
  await volume(0.18)
  await expect.poll(height).toBeGreaterThan(65)
  await page.keyboard.press('Escape')
  await expect(main).toHaveAttribute('data-obs', 'false')
  await expect(main).toHaveAttribute('data-source', 'microphone')
  expect(await page.evaluate(() => (window as AudioWindow).tone.requests)).toEqual([audioOnly])
  expect(await page.evaluate(() => (window as AudioWindow).tone.movements)).toEqual([])

  // В первые 650 мс с начала вздрагивания должно быть одно короткое движение.
  await volume(0.92)
  await page.waitForFunction(() => {
    const { movements } = (window as AudioWindow).tone
    const performer = document.querySelector<SVGGElement>('#performer')!
    const { e, f } = performer.transform.baseVal.getItem(0).matrix
    return !e && !f && movements.length > 0 && performance.now() - movements[0] >= 650
  }, undefined, { timeout: 5000 })
  const moves = await page.evaluate(() => (window as AudioWindow).tone.movements)
  const offsets = moves.map(t => t - moves[0])
  expect(offsets.some(t => t >= 300 && t < 650)).toBe(false)
  await volume(0)
  await expect(mouth).toHaveAttribute('display', 'none')

  await volume(0.18)
  await expect.poll(height).toBeGreaterThan(65)
  await expect(mouth).toHaveAttribute('display', 'inline')
  await page.evaluate(async () => {
    const { tracks, context } = (window as AudioWindow).tone
    tracks[0].dispatchEvent(new Event('ended'))
    await context.close()
  })
  await expect(main).toHaveAttribute('data-source', 'stopped')
  await expect(page.getByRole('alert')).toContainText('Устройство отключено')
  await expect(mouth).toHaveAttribute('display', 'none')

  await start.click()
  await expect(main).toHaveAttribute('data-source', 'microphone')
  await volume(0.18)
  await expect(mouth).toHaveAttribute('display', 'inline')
  await page.getByRole('button', { name: 'Мимика', exact: true }).click()
  await expect(main).toHaveAttribute('data-mode', 'avatar')
  await expect(main).toHaveAttribute('data-source', 'stopped')
  await expect(mouth).toHaveAttribute('display', 'none')
  const result = await page.evaluate(async () => {
    const { tracks, requests, context } = (window as AudioWindow).tone
    const states = tracks.map(track => track.readyState)
    await context.close()
    return { states, requests }
  })
  expect(result.requests).toEqual([audioOnly, audioOnly])
  expect(result.states).toEqual(['ended', 'ended'])
  expect(models).toEqual([])
})
