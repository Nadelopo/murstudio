import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from '@playwright/test'
import { studio } from './addresses'

const fps = 30

type Frame = {
  jpeg: Buffer
  slot: number
}

async function bounded<T>(task: Promise<T>) {
  const timeout = AbortSignal.timeout(10000)
  return Promise.race([task, new Promise<never>((_, reject) => {
    timeout.addEventListener('abort', () => reject(new Error('Таймаут записи вкладки OBS.')), { once: true })
  })])
}

// Только уже подтверждённая страница тестового приёмника. Chrome отдаёт
// содержимое этой вкладки, без панели браузера, рабочего стола и звука.
export async function recordOutput(page: Page, path: string) {
  const address = page.url()
  if ((address !== studio + '/obs' && address !== studio + '/obs/') ||
      !await page.evaluate(() => history.state?.privateOutput === true && innerWidth === 1080 && innerHeight === 1080) ||
      !await page.locator('#cat').isVisible()) {
    throw new Error('Для записи нужен подтверждённый локальный вывод 1080 × 1080.')
  }

  await mkdir(dirname(path), { recursive: true })
  const session = await page.context().newCDPSession(page)
  const encoder = spawn(process.env.MUR_FFMPEG ?? 'ffmpeg', [
    '-n', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0',
    '-an', '-c:v', 'libvpx', '-threads', '2', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1800k',
    '-pix_fmt', 'yuv420p', '-f', 'webm', resolve(path),
  ], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })

  let error: Error | undefined
  let details = ''
  let stopping = false
  let first = 0
  let frames = 0
  let received = 0
  let repeats = 0
  let current: Frame | undefined
  let pending: Frame | undefined

  const closed = new Promise<number | null>(done => encoder.once('close', done))
  encoder.stderr.setEncoding('utf8').on('data', chunk => { details = (details + chunk).slice(-1000) })
  encoder.on('error', fail)
  encoder.stdin.on('error', fail)
  encoder.on('close', code => {
    if (code !== 0 || !stopping) {
      fail(new Error('FFmpeg завершился досрочно. ' + details))
    }
  })

  function fail(reason: Error) {
    if (error) return

    error = reason
    clearInterval(timer)
    if (encoder.exitCode === null && !encoder.killed) {
      encoder.kill()
    }
  }

  // При тишине повторяем последнее изображение ровно до следующего кадра.
  // При перегрузке хранится только один новый JPEG сверх текущего.
  function flush(until: number) {
    while (current && !error && frames < until && !encoder.stdin.writableNeedDrain) {
      if (pending && frames >= pending.slot) {
        current = pending
        pending = undefined
      } else if (frames > current.slot) {
        repeats++
      }
      encoder.stdin.write(current.jpeg)
      frames++
    }
  }

  function slot() {
    return Math.ceil((performance.now() - first) * fps / 1000)
  }

  const timer = setInterval(() => flush(slot()), 1000 / fps)
  const ended = () => fail(new Error('Страница OBS закрылась до окончания записи.'))
  page.once('close', ended)
  session.on('Page.screencastFrame', ({ data, sessionId }) => {
    session.send('Page.screencastFrameAck', { sessionId }).catch(reason => {
      if (!stopping) {
        fail(reason)
      }
    })
    if (error || stopping) return
    if (page.url() !== address) {
      fail(new Error('Страница приёмника изменилась во время записи.'))
      return
    }

    received++
    const jpeg = Buffer.from(data, 'base64')
    if (!current) {
      first = performance.now()
      current = { jpeg, slot: 0 }
      return
    }
    const next = slot()
    flush(next)
    pending = { jpeg, slot: next }
  })

  async function detach() {
    stopping = true
    clearInterval(timer)
    page.off('close', ended)
    await bounded(session.detach()).catch(() => {})
  }

  try {
    await bounded(session.send('Page.startScreencast', {
      format: 'jpeg', quality: 87, maxWidth: 1080, maxHeight: 1080,
    }))
    const deadline = performance.now() + 10000
    while (!current && !error && performance.now() < deadline) {
      await delay(20)
    }
    if (error || !current) {
      throw error ?? new Error('Нет первого изображения приёмника.')
    }
  } catch (reason) {
    fail(reason as Error)
    await detach()
    throw reason
  }

  return async function stop() {
    const target = slot()
    await detach()
    try {
      const deadline = performance.now() + 10000
      while (frames < target && !error && performance.now() < deadline) {
        flush(target)
        if (frames < target) {
          await delay(10)
        }
      }
      if (error || frames < target) {
        throw error ?? new Error('FFmpeg перестал принимать изображения.')
      }

      encoder.stdin.end()
      const code = await bounded(closed)
      if (error || code !== 0) {
        throw error ?? new Error('Ошибка завершения записи. ' + details)
      }
      return { seconds: frames / fps, frames, received, repeats }
    } catch (reason) {
      fail(reason as Error)
      throw reason
    }
  }
}
