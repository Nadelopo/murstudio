import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { CharacterId } from '../../src/core/characters'
import type { Action, Notice, Overview, Peer, Problem, SourceState } from '../shared/protocol'
import { link, ownerKeys, storeOwner, viewerTag } from './keys'
import { useRemoteCamera, type StudioCamera } from './useRemoteCamera'
import { connect, type Socket } from './socket'

const errors: Record<Problem, string> = {
  denied: 'У этой вкладки больше нет доступа. Можно создать новую сцену.',
  expired: 'Время подтверждения вышло. Подключите устройство ещё раз.',
  busy: 'Уже подключён другой телефон. Сначала отключите его.',
  replaced: 'Сцена открыта в другой вкладке. Возобновите управление здесь.',
  invalid: 'Не удалось прочитать ответ. Обновите страницу.',
  revoked: 'Доступ к сцене отозван.',
  capacity: 'Слишком много подключений. Повторите позже.',
  offline: 'Связь с сервисом потеряна. Проверьте сеть и повторите.',
  stopped: 'Подключение завершено.',
  unavailable: 'Не удалось сохранить изменение. Попробуйте ещё раз.',
}

export type Owner = ReturnType<typeof useOwner>

export function useOwner(automatic = () => true, phoneAddress = () => location.origin, wantsCutout = () => false,
  studio?: StudioCamera) {
  let socket: Socket | undefined
  let timer: number | undefined
  let expires = 0
  let deleting = false
  const scene = shallowRef(ownerKeys() ?? null)
  const access = ref('')
  const active = shallowRef<SourceState>()
  const state = shallowRef<Overview>()
  const character = ref<CharacterId>('cat')
  const error = ref('')
  const storageError = ref('')
  const waiting = ref(false)
  const invitation = ref('')
  const inviting = ref(false)
  const expired = ref(false)
  const removed = ref(false)
  const seconds = ref(0)
  const connected = computed(() => !!state.value?.connected)
  const source = ref('')
  const { preview, ...remote } = useRemoteCamera(active, command => socket?.send(command), studio)
  watch([scene, () => state.value?.linkTag], async ([keys, tag], _, onCleanup) => {
    source.value = ''
    if (!keys?.viewerKey || !tag) return

    let active = true
    onCleanup(() => { active = false })
    if (await viewerTag(keys.viewerKey) === tag && active) {
      source.value = link(location.origin, '/obs', keys.scene, keys.viewerKey)
    }
  }, { flush: 'sync' })

  const status = computed(() => {
    if (waiting.value) return 'Подключаемся…'
    if (scene.value && !state.value) return 'Связь потеряна'
    if (!state.value) return 'Предпросмотр'
    if (state.value.pendingPhone || state.value.pendingViewer) return 'Подтвердите устройство'
    if (state.value.failed || state.value.resumable) return 'Связь потеряна'
    if (!state.value.viewer) return 'Ждём OBS'
    if (!state.value.phone) return 'Ждём телефон'
    return connected.value ? 'Подключено' : 'Проверяем связь'
  })

  function persist(value: typeof scene.value, retry = false) {
    const previousKey = scene.value?.viewerKey
    scene.value = value

    // Пока запись была запрещена, в соседней вкладке могли сохранить другую сцену.
    const saved = ownerKeys()
    if (value && saved && saved.scene !== value.scene) {
      storageError.value = 'В этом браузере уже сохранена другая сцена. Управляйте текущей сценой из открытой вкладки.'
      return
    }
    // Ответ на перевыпуск может задержаться до смены владельца. Старое
    // соединение ещё не получило replaced, но новая ссылка уже записана.
    if (!retry && value && saved?.viewerKey && saved.viewerKey !== previousKey && saved.viewerKey !== value.viewerKey) {
      storageError.value = 'Ссылка изменилась в другой вкладке. Проверьте, где открыта сцена.'
      return
    }

    const stored = saved !== undefined && storeOwner(value)
    storageError.value = ''
    if (value && (!stored || ownerKeys()?.ownerKey !== value.ownerKey)) {
      storageError.value = retry
        ? 'Сохранить доступ пока не удалось. Проверьте настройки браузера.'
        : 'Разрешите сайту хранить данные и попробуйте снова.'
    }
  }

  async function retryStorage() {
    const keys = scene.value
    const connection = socket
    const tag = state.value?.linkTag
    if (!storageError.value || !keys || tag === undefined) return

    const local = keys.viewerKey && await viewerTag(keys.viewerKey)
    if (connection !== socket || keys !== scene.value || tag !== state.value?.linkTag) return

    // В другой вкладке той же сцены могли перевыпустить ссылку за время
    // запрета чтения. Сохранённая копия тоже проверяется перед показом.
    if (tag && local !== tag) {
      const saved = ownerKeys()
      if (saved?.scene === keys.scene && saved.ownerKey === keys.ownerKey) {
        scene.value = saved
        storageError.value = ''
        return
      }
    }
    persist(local === tag ? keys : { ...keys, viewerKey: null }, true)
  }

  function cancelTimer() {
    clearInterval(timer)
    inviting.value = false
    invitation.value = ''
    seconds.value = 0
  }

  function close() {
    preview.reset()
    socket?.close()
    socket = undefined
    cancelTimer()
    state.value = undefined
    active.value = undefined
    access.value = ''
    waiting.value = false
  }

  function lost(code: Problem) {
    close()
    if (code === 'revoked' || code === 'denied') {
      const saved = ownerKeys()
      if (saved && saved.scene !== scene.value?.scene) {
        scene.value = saved
        storageError.value = ''
      } else {
        persist(null)
      }
    }
    removed.value = deleting && code === 'revoked'
    error.value = removed.value ? '' : errors[code]
    deleting = false
  }

  function update(message: Notice) {
    waiting.value = false
    switch (message.type) {
      case 'access':
        access.value = message.token
        if (studio) socket?.send({ type: 'previewEnable' })
        break
      case 'preview':
      case 'previewSignal':
        preview.notice(message)
        break
      case 'source':
        if (message.source !== 'phone') preview.reset()
        active.value = message
        break
      case 'created':
        persist({ scene: message.scene, ownerKey: message.ownerKey, viewerKey: message.viewerKey })
        break
      case 'state':
        state.value = message
        character.value = message.character
        if (message.pendingPhone || message.phone) cancelTimer()
        if (!message.hasLink && scene.value?.viewerKey) {
          persist({ ...scene.value, viewerKey: null })
        }
        break
      case 'rotated':
        if (scene.value) persist({ ...scene.value, viewerKey: message.viewerKey })
        break
      case 'activeInvite':
      case 'invite':
        if (!scene.value) return
        if (message.type === 'invite' && !inviting.value) return
        cancelTimer()
        expired.value = false
        if (message.type === 'invite') {
          invitation.value = message.room
            ? link(phoneAddress(), '/local-phone', message.room, message.key)
            : link(phoneAddress(), '/phone', scene.value.scene, message.key)
          if (!invitation.value) {
            send({ type: 'revoke', role: 'phone' })
            error.value = 'Не удалось проверить адрес телефона. Повторите подключение по QR.'
            return
          }
        }
        expires = performance.now() + message.ttl
        seconds.value = Math.ceil(message.ttl / 1000)
        timer = window.setInterval(() => {
          seconds.value = Math.ceil((expires - performance.now()) / 1000)
          if (seconds.value <= 0) {
            expired.value = true
            cancelTimer()
          }
        }, 200)
        break
      case 'error':
        deleting = false
        error.value = message.code === 'unavailable' && (inviting.value || seconds.value)
          ? 'Не удалось подключить телефон. Проверьте интернет и запросите новый QR.'
          : errors[message.code]
        inviting.value = false
        if (message.code === 'unavailable') cancelTimer()
        break
    }
  }

  function open(forDraft = false) {
    const current = storageError.value ? undefined : ownerKeys()
    // У локального черновика ещё нет прав. Чужая новая сцена не должна
    // становиться его адресатом даже при совпадении нулевых ревизий.
    if (forDraft && current && current.scene !== scene.value?.scene) {
      throw new Error('В другой вкладке появилась новая сцена. Проверьте её перед применением рисунка.')
    }
    close()
    deleting = false
    removed.value = false
    error.value = ''
    waiting.value = true
    if (!storageError.value) {
      if (current === null && scene.value) {
        scene.value = null
        waiting.value = false
        error.value = 'Ключ сцены удалён в другой вкладке. Создайте новую сцену.'
        return
      }
      if (current === undefined && scene.value) {
        storageError.value = 'Не удалось прочитать хранилище. Проверьте настройки браузера.'
      } else {
        scene.value = current ?? null
      }
    }
    const saved = scene.value
    socket = connect(saved ? { type: 'owner', scene: saved.scene, key: saved.ownerKey }
      : { type: 'create', character: character.value }, update, lost, preview.confirmed)
  }

  function send(command: Action) {
    error.value = ''
    if (command.type === 'invite') inviting.value = true
    if (command.type === 'delete' || (command.type === 'revoke' && command.role === 'phone')) preview.reset()
    if (command.type === 'delete') deleting = true
    // Потеря ответа после смены прав не должна вернуть в интерфейс старую ссылку.
    if (command.type === 'rotate' && scene.value) persist({ ...scene.value, viewerKey: null })
    if (command.type === 'revoke' && command.role === 'phone') cancelTimer()
    if (!socket?.send(command)) lost('offline')
  }

  function choose(id: CharacterId) {
    if (!scene.value) character.value = id
    else if (state.value) send({ type: 'set', character: id })
  }

  function decide(role: Peer, id: string, accept: boolean) {
    const mode = role === 'phone' && accept && wantsCutout() ? 'cutout' : undefined
    send({ type: 'decide', role, id, accept, mode })
  }

  function restore() {
    if (automatic() && scene.value && !socket) {
      open()
    }
  }

  onMounted(() => {
    restore()
    window.addEventListener('pagehide', close)
    window.addEventListener('pageshow', restore)
  })
  onBeforeUnmount(() => {
    close()
    window.removeEventListener('pagehide', close)
    window.removeEventListener('pageshow', restore)
  })

  return { ...remote, scene, state, character, error, storageError, waiting, invitation, inviting, seconds, connected,
    status, source, open: () => open(), openForDraft: () => open(true),
    close, send, choose, decide, retryStorage, access, active, expired, removed }
}
