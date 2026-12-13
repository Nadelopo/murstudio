import { randomInt } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { sanitize } from '../src/core/settings'
import { irisLimit } from '../src/core/face'
import type { Command } from '../src/obs/protocol'
import type { Calibration } from '../src/studio'

export function localRequest(request: IncomingMessage, path: string) {
  const { headers, socket, method } = request
  const host = 'localhost:' + socket.localPort
  const origin = 'http://' + host
  if (!['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(socket.remoteAddress ?? '') ||
    headers.host !== host || headers['sec-fetch-site'] !== 'same-origin' ||
    (headers.origin && headers.origin !== origin)) return false

  let page: URL
  try {
    page = new URL(headers.referer ?? '')
  } catch {
    return false
  }
  if (page.origin !== origin) return false
  if (path === '/_mur/view') {
    return method === 'GET' && (page.pathname === '/obs' || page.pathname === '/obs/')
  }
  if (page.pathname !== '/' && page.pathname !== '/index.html') return false
  if (path === '/_mur/panel' || path === '/_mur/phone') return method === 'GET'

  return method === 'POST' && (path === '/_mur/command' || path === '/_mur/character') && headers.origin === origin &&
    headers['content-type'] === 'application/json' && headers['x-murstudio'] === 'panel'
}

function calibration(raw: unknown): Calibration | undefined {
  if (raw === undefined) return
  const { motion, expression } = raw as Calibration
  const { x, y, roll } = motion
  const { blinkLeft, blinkRight, smileLeft, smileRight, jaw } = expression
  const bounded = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1
  if (![x, y, blinkLeft, blinkRight, smileLeft, smileRight, jaw].every(bounded) ||
    !Number.isFinite(roll) || Math.abs(roll) > Math.PI / 2) {
    throw new Error('Повторите калибровку.')
  }

  const checked: Calibration['expression'] = { blinkLeft, blinkRight, smileLeft, smileRight, jaw }
  for (const key of ['browLeft', 'browRight', 'gazeX', 'gazeY'] as const) {
    if (!Object.hasOwn(expression, key)) continue
    const value = expression[key]
    const limit = key === 'gazeX' ? irisLimit.x : key === 'gazeY' ? irisLimit.y : 1
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) {
      throw new Error('Повторите калибровку.')
    }

    checked[key] = value
  }
  if ((checked.gazeX === undefined) !== (checked.gazeY === undefined)) {
    throw new Error('Повторите калибровку.')
  }

  return { motion: { x, y, roll }, expression: checked }
}

function isMode(value: string) {
  return value === 'voice' || value === 'avatar' || value === 'cutout'
}

export function readCommand(input: unknown): Command {
  const cmd = input as Command
  if (cmd.action === 'stop' || cmd.action === 'calibrate' || cmd.action === 'reset') {
    return { action: cmd.action }
  }
  if (cmd.action === 'change' && isMode(cmd.mode)) {
    return { action: 'change', mode: cmd.mode, settings: sanitize(cmd.settings) }
  }
  if (cmd.action === 'start') {
    const { source, mode, label } = cmd.options
    if (isMode(mode) && (source === 'demo' || source === (mode === 'voice' ? 'microphone' : 'camera')) &&
      typeof label === 'string' && label.length <= 512 && (source === 'demo' || label.trim())) {
      return {
        action: 'start',
        code: typeof cmd.code === 'string' ? cmd.code : '',
        options: {
          source, mode, label: source === 'demo' ? '' : label,
          settings: sanitize(cmd.options.settings),
          calibration: calibration(cmd.options.calibration),
        },
      }
    }
  }

  throw new Error('Проверьте выбранное устройство и режим.')
}

// Веб-страница не должна сама выдавать себе право на доступ к камере в фоне.
// Код виден только владельцу процесса в терминале и меняется после применения.
export function pairing(test: boolean, announce: (pin: string) => void) {
  let code = ''
  let denied = 0

  function rotate() {
    const previous = code
    do {
      code = test ? '549216' : String(randomInt(100000, 1000000))
    } while (!test && code === previous)
    denied = 0
    announce(code)
  }

  return {
    rotate,
    accept(value: string) {
      const match = !!code && value === code
      if (match || ++denied >= 5) rotate()
      return match
    },
  }
}
