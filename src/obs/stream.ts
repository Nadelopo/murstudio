// EventSource не принимает заголовок допуска. Для приватного потока читаем
// те же события через fetch. Секрет не попадает в URL, историю и журналы.
export class PrivateStream extends EventTarget {
  onerror?: () => void
  private readonly abort = new AbortController()
  private timer?: number

  constructor(private readonly path: string, private readonly token: string) {
    super()
    this.listen()
  }

  close() {
    clearTimeout(this.timer)
    this.abort.abort()
  }

  private async listen() {
    const { signal } = this.abort
    let retry = true
    try {
      const result = await fetch(this.path, {
        signal,
        headers: { 'X-Murstudio-Access': this.token },
        redirect: 'error',
        cache: 'no-store',
      })
      if (result.status === 403) {
        retry = false
      }
      if (!result.ok || !result.body) {
        throw new Error()
      }

      const reader = result.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      while (!signal.aborted) {
        const { done, value } = await reader.read()
        if (done || signal.aborted) break

        buffer += value
        let split: number
        while ((split = buffer.indexOf('\n\n')) !== -1 && !signal.aborted) {
          const message = buffer.slice(0, split)
          buffer = buffer.slice(split + 2)
          const match = /^event: (status|packet|frame|clear|wardrobe)\ndata: (.+)$/s.exec(message)
          if (match) {
            this.dispatchEvent(new MessageEvent(match[1], { data: match[2] }))
          }
        }
        if (buffer.length > (buffer.startsWith('event: wardrobe\n') ? 9 * 1024 * 1024 : 2_000_000)) {
          await reader.cancel()
          break
        }
      }
    } catch {
      // При отзыве допуска сокет также закроется. Ждём новый ключ от сервиса.
    }
    if (signal.aborted) return

    this.onerror?.()
    if (retry && !signal.aborted) {
      this.timer = window.setTimeout(() => this.listen(), 1000)
    }
  }
}

export function listen(path: string, token: string) {
  return token ? new PrivateStream(path, token) : new EventSource(path)
}
