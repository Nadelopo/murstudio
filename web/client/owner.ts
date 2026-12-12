import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { CharacterId } from '../../src/core/characters'
import type { Action, Notice, Overview, Peer, Problem } from '../shared/protocol'
import { link, ownerKeys, storeOwner } from './keys'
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

export function useOwner() {
  let socket: Socket | undefined
  let timer: number | undefined
  let expires = 0
  let deleting = false
  const scene = shallowRef(ownerKeys())
  const state = shallowRef<Overview>()
  const character = ref<CharacterId>('cat')
  const error = ref('')
  const storageError = ref(false)
  const waiting = ref(false)
  const invitation = ref('')
  const seconds = ref(0)
  const connected = computed(() => !!state.value?.connected)
  const source = computed(() => scene.value?.viewerKey ? link('/obs', scene.value.scene, scene.value.viewerKey) : '')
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

  function persist(value: typeof scene.value) {
    scene.value = value
    storageError.value = !storeOwner(value)
  }

  function cancelTimer() {
    clearInterval(timer)
    invitation.value = ''
    seconds.value = 0
  }

  function close() {
    socket?.close()
    socket = undefined
    cancelTimer()
    state.value = undefined
    waiting.value = false
  }

  function lost(code: Problem) {
    close()
    if (code === 'revoked' || code === 'denied') {
      const saved = ownerKeys()
      if (saved && saved.scene !== scene.value?.scene) scene.value = saved
      else persist(null)
    }
    error.value = deleting && code === 'revoked' ? '' : errors[code]
    deleting = false
  }

  function update(message: Notice) {
    waiting.value = false
    switch (message.type) {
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
      case 'invite':
        if (!scene.value) return
        cancelTimer()
        invitation.value = link('/phone', scene.value.scene, message.key)
        expires = performance.now() + message.ttl
        seconds.value = Math.ceil(message.ttl / 1000)
        timer = window.setInterval(() => {
          seconds.value = Math.ceil((expires - performance.now()) / 1000)
          if (seconds.value <= 0) cancelTimer()
        }, 200)
        break
      case 'error':
        deleting = false
        error.value = errors[message.code]
        break
    }
  }

  function open() {
    close()
    deleting = false
    error.value = ''
    waiting.value = true
    if (!storageError.value) {
      const current = ownerKeys()
      if (!current && scene.value) {
        scene.value = null
        waiting.value = false
        error.value = 'Ключ сцены удалён в другой вкладке. Создайте новую сцену.'
        return
      }
      scene.value = current
    }
    const saved = scene.value
    socket = connect(saved ? { type: 'owner', scene: saved.scene, key: saved.ownerKey }
      : { type: 'create', character: character.value }, update, lost)
  }

  function send(command: Action) {
    error.value = ''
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
    send({ type: 'decide', role, id, accept })
  }

  function restore() {
    if (scene.value && !socket) open()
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

  return { scene, state, character, error, storageError, waiting, invitation, seconds, connected,
    status, source, open, send, choose, decide }
}
