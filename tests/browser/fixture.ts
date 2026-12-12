import { test as base, expect } from '@playwright/test'

export { expect }

export const test = base.extend({
  page: async ({ page, context, baseURL }, use) => {
    const external: string[] = []
    const errors: string[] = []
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === baseURL || url.protocol === 'data:' || url.protocol === 'blob:') {
        return route.continue()
      }

      external.push(url.href)
      return route.abort('blockedbyclient')
    })

    // Нет обращения к устройствам даже при ошибке в сценарии или коде приложения.
    await page.addInitScript(() => {
      if (!Object.hasOwn(navigator.mediaDevices, 'enumerateDevices')) {
        Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
          configurable: true,
          value: async () => [],
        })
      }
      if (!Object.hasOwn(navigator.mediaDevices, 'getUserMedia')) {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          configurable: true,
          value: () => { throw new Error('В тесте запрещены реальные устройства') },
        })
      }
    })
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (message.type() !== 'error') return

      const text = message.text()
      if (text.includes('400') && message.location().url.endsWith('/_mur/command') &&
        test.info().annotations.some(a => a.type === 'expected-command-rejection')) return
      if (text.startsWith('INFO: Created TensorFlow Lite XNNPACK delegate for CPU')) return
      if (text.includes('404') && message.location().url.endsWith('face_landmarker.task') &&
        test.info().title.startsWith('недоступная модель')) return

      errors.push(text.slice(0, 350))
    })
    await use(page)
    expect(external, 'Внешние запросы').toEqual([])
    expect(errors, 'Необработанные исключения и ошибки консоли').toEqual([])
  },
})
