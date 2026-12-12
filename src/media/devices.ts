export function createDeviceList(listener: (devices: MediaDeviceInfo[], error: string) => void) {
  const media = navigator.mediaDevices
  let revision = 0
  let disposed = false

  async function refresh() {
    if (disposed) return

    const request = ++revision
    let devices: MediaDeviceInfo[]
    try {
      devices = await media.enumerateDevices()
    } catch {
      if (request === revision) {
        listener([], 'Не удалось получить список устройств. Проверьте разрешения браузера и обновите список.')
      }
      return
    }

    // После выдачи доступа может прийти новый список с раскрытыми названиями.
    if (request !== revision) return

    listener(devices.filter(d => d.kind === 'audioinput' || d.kind === 'videoinput'), '')
  }

  media?.addEventListener('devicechange', refresh)
  return {
    refresh,
    dispose() {
      if (disposed) return

      disposed = true
      revision++
      media?.removeEventListener('devicechange', refresh)
    },
  }
}
