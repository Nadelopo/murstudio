import { ref } from 'vue'

export function usePhoneAddress() {
  const origin = ref('')
  const problem = ref('')
  const checking = ref(false)
  const hosted = ref(false)

  async function check() {
    if (checking.value) {
      return false
    }

    checking.value = true
    try {
      const response = await fetch('/_mur/phone', { signal: AbortSignal.timeout(35000), redirect: 'error' })
      if (!response.ok) {
        throw new Error()
      }

      const info = await response.json()
      hosted.value = info.hosted === true
      if (info.origin) {
        const url = new URL(info.origin)
        if (url.protocol !== 'https:' || url.origin !== info.origin) {
          throw new Error()
        }
      }
      origin.value = info.origin
      problem.value = info.error
      return !!info.origin
    } catch {
      origin.value = ''
      problem.value = 'Не удалось проверить адрес. Убедитесь, что запущен pnpm start, и повторите проверку.'
      return false
    } finally {
      checking.value = false
    }
  }

  return { origin, problem, checking, check, hosted }
}
