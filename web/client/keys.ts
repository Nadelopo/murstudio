import { idPattern, secretPattern } from '../shared/protocol'

export type Keys = { scene: string; key: string }
export type OwnerKeys = { scene: string; ownerKey: string; viewerKey: string | null }

export function readKeys(text: string | null): Keys | null {
  if (!text || text.length !== 66 || text[22] !== '.') return null
  const scene = text.slice(0, 22)
  const key = text.slice(23)
  return idPattern.test(scene) && secretPattern.test(key) ? { scene, key } : null
}

export function link(origin: string, path: '/obs' | '/phone' | '/local-phone', scene: string, key: string) {
  const address = URL.parse(origin)
  if (!address || address.origin !== origin || (path !== '/obs' && address.protocol !== 'https:')) {
    return ''
  }
  return origin + path + '#' + scene + '.' + key
}

export function takeFragment() {
  const text = location.hash.slice(1)
  if (location.hash) history.replaceState(null, '', location.pathname)
  return text
}

const ownerSlot = 'mur.web.owner'
const viewerSlot = 'mur.web.output'
const recoverySlot = 'mur.web.resume'

// undefined означает отказ чтения, null — отсутствие пригодной записи.
export function ownerKeys(): OwnerKeys | null | undefined {
  let data: string | null
  try {
    data = localStorage.getItem(ownerSlot)
  } catch {
    return undefined
  }

  try {
    const saved = JSON.parse(data ?? 'null')
    if (typeof saved?.scene !== 'string' || !idPattern.test(saved.scene) ||
        typeof saved.ownerKey !== 'string' || !secretPattern.test(saved.ownerKey) ||
        (saved.viewerKey !== null && (typeof saved.viewerKey !== 'string' || !secretPattern.test(saved.viewerKey)))) {
      return null
    }
    return { scene: saved.scene, ownerKey: saved.ownerKey, viewerKey: saved.viewerKey }
  } catch {
    return null
  }
}

export function storeOwner(keys: OwnerKeys | null) {
  try {
    if (keys) localStorage.setItem(ownerSlot, JSON.stringify(keys))
    else localStorage.removeItem(ownerSlot)
    return true
  } catch {
    return false
  }
}

// При восстановлении вкладки у неё может быть ключ от предыдущей ссылки.
// Отпечаток — первые 128 бит SHA-256, он не даёт прав просмотра.
export async function viewerTag(key: string) {
  try {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
    return Array.from(new Uint8Array(bytes, 0, 16), n => n.toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}

function bindingKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function viewerKeys(fragment: string) {
  try {
    if (fragment) sessionStorage.removeItem(viewerSlot)
    const keys = readKeys(fragment || sessionStorage.getItem(viewerSlot))
    if (!keys) return null

    // OBS перезагружает текущую вкладку или открывает исходный адрес заново.
    // Ключ привязки остаётся только в хранилище браузера получателя.
    sessionStorage.setItem(viewerSlot, keys.scene + '.' + keys.key)
    const slot = 'mur.web.binding.' + keys.scene
    let binding = localStorage.getItem(slot) ?? ''
    if (!secretPattern.test(binding)) {
      binding = bindingKey()
      localStorage.setItem(slot, binding)
    }
    return { ...keys, binding }
  } catch {
    return null
  }
}

export function recoveryKeys() {
  try {
    return readKeys(sessionStorage.getItem(recoverySlot))
  } catch {
    return null
  }
}

export function storeRecovery(keys: Keys | null) {
  try {
    if (keys) sessionStorage.setItem(recoverySlot, keys.scene + '.' + keys.key)
    else sessionStorage.removeItem(recoverySlot)
  } catch {
    // Без хранилища восстановление возможно только в текущем документе.
  }
}
