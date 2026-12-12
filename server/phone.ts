import { request } from 'node:https'
import { isIP } from 'node:net'
import { config, TlsValidationError } from '../web/server/config'
import { BrowserUnavailable, phoneSite } from './phoneBrowser'

export type PhoneInfo = {
  origin: string
  error: string
  testCA?: string | Buffer
  hosted?: () => Promise<boolean>
}

function isLoopback(host: string) {
  const name = host.replace(/\.$/, '')
  return name === 'localhost' || name.endsWith('.localhost') || name === '[::1]' ||
    (isIP(name) === 4 && name.startsWith('127.')) || /^\[::ffff:7f[\da-f]{2}:/.test(name)
}

function validOrigin(address: string, test: boolean) {
  const origin = URL.parse(address)
  if (!origin || origin.protocol !== 'https:' || origin.origin !== address || origin.port === '0') {
    throw new Error('Укажите в MUR_WEB_ORIGIN адрес https://имя:порт без пути и параметров.')
  }
  if (test) {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
      throw new Error('Тестовый сервер работает только на этом компьютере.')
    }
  } else if (isLoopback(origin.hostname) || ['[::]', '[::ffff:0:0]', '0.0.0.0'].includes(origin.hostname)) {
    throw new Error('На телефоне localhost указывает на сам телефон. Укажите доступное в сети имя и IP компьютера.')
  }

  return origin
}

export function phoneConfig(env: NodeJS.ProcessEnv) {
  const { MUR_WEB_ORIGIN: address, MUR_WEB_HOST: host } = env
  if (!address || !host) {
    throw new Error('Для своего домена проверьте MUR_WEB_ORIGIN и MUR_WEB_HOST. Для подключения через сайт запустите pnpm dev --host.')
  }

  validOrigin(address, env.MUR_E2E === '1')

  const binding = isIP(host) === 6 ? URL.parse('https://[' + host + ']')?.hostname : host
  if (!isIP(host) || !binding) {
    throw new Error('Укажите IP компьютера в MUR_WEB_HOST и перезапустите pnpm start.')
  }
  if (env.MUR_E2E === '1') {
    if (!isLoopback(binding)) {
      throw new Error('Тестовый сервер работает только на этом компьютере.')
    }
  } else {
    if (isLoopback(binding)) {
      throw new Error('На телефоне localhost указывает на сам телефон. Укажите доступное в сети имя и IP компьютера.')
    }
    if (!env.MUR_TLS_CERT || !env.MUR_TLS_KEY) {
      throw new Error('Укажите доверенный сертификат MUR_TLS_CERT и его ключ MUR_TLS_KEY. Перезапустите pnpm start.')
    }
  }

  try {
    return config(env)
  } catch (reason) {
    if (reason instanceof TlsValidationError) {
      throw new Error(reason.message + ' Затем перезапустите pnpm start.')
    }

    throw new Error('Проверьте доступность файлов MUR_TLS_CERT и MUR_TLS_KEY в формате PEM. Затем перезапустите pnpm start.')
  }
}

function explain(code?: string) {
  if (code === 'CERT_HAS_EXPIRED') {
    return 'Срок действия сертификата TLS истёк. Обновите сертификат и перезапустите pnpm start.'
  }
  if (code === 'CERT_NOT_YET_VALID') {
    return 'Сертификат TLS ещё не действует. Проверьте часы и дату начала действия.'
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return 'Сверьте MUR_WEB_ORIGIN с именем в сертификате TLS.'
  }
  if (code && /CERT|TLS|SSL|ISSUER|VERIFY/.test(code)) {
    return 'Не удалось проверить TLS. Проверьте доверие к сертификату и полную цепочку в MUR_TLS_CERT.'
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'Компьютер не нашёл адрес телефона. Проверьте DNS и имя в MUR_WEB_ORIGIN.'
  }

  return 'Страница телефона не отвечает. Проверьте адрес, порт HTTPS и подключение к сети.'
}

// Проверяем тот же URL, который попадёт в QR, без приглашения и переходов
// по Location. Адрес задаётся при запуске процесса, не в запросе панели.
export async function checkPhone(info: PhoneInfo, test: boolean): Promise<PhoneInfo> {
  const { origin, error } = info
  if (!origin || error) {
    return { origin: '', error: error || 'Настройте MUR_WEB_ORIGIN и перезапустите pnpm start.' }
  }

  try {
    validOrigin(origin, test && !(info.hosted && origin === phoneSite))
    if (info.hosted && !test && origin !== phoneSite) throw new Error()
  } catch {
    return { origin: '', error: 'Проверьте HTTPS-адрес в MUR_WEB_ORIGIN и перезапустите pnpm start.' }
  }

  try {
    if (info.hosted) {
      return await info.hosted() ? { origin, error: '' } :
        { origin: '', error: 'Сайт Мурстудии пока не подтвердил подключение телефона. Попробуйте ещё раз.' }
    }
    const ready = await new Promise<boolean>((resolve, reject) => {
      const req = request(origin + '/phone', {
        method: 'HEAD',
        agent: false,
        signal: AbortSignal.timeout(4000),
        rejectUnauthorized: true,
        ca: test ? info.testCA : undefined,
      }, response => {
        response.resume()
        resolve(response.statusCode === 200 && response.headers['x-murstudio-page'] === 'phone' &&
          /^text\/html(?:;|$)/i.test(response.headers['content-type'] ?? ''))
      })
      req.once('error', reject)
      req.end()
    })
    if (!ready) {
      return { origin: '', error: 'По адресу QR нет страницы телефона. Проверьте MUR_WEB_ORIGIN, порт и сборку dist-phone.' }
    }

    return { origin, error: '' }
  } catch (reason) {
    if (info.hosted) {
      if (reason instanceof BrowserUnavailable) {
        return { origin: '', error: 'Не удалось запустить фоновый браузер. Проверьте, что на ПК установлен Chrome или Edge, и повторите попытку.' }
      }
      return { origin: '', error: 'Сайт Мурстудии недоступен. Проверьте интернет на ПК и телефоне и повторите попытку.' }
    }
    return { origin: '', error: explain((reason as NodeJS.ErrnoException).code) }
  }
}
