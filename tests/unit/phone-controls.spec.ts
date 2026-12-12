import { describe, expect, it } from 'vitest'
import { cameraMessage, readCameraMessage, type CameraReport, type CameraCommand } from '../../web/shared/phoneControls'
import { parseRequest } from '../../web/server/request'

const session = 'a'.repeat(22)
const layout = { eyes: { size: 130, x: -30, y: 30 }, mouth: { size: 70, x: 0, y: -3 } }
const settings = { mirror: true, smoothing: 100, ...layout }
const report: CameraReport = {
  state: 'tracking', calibrated: true, allowed: true, unsupported: false,
  choices: ['front', 'back', 'unknown'], selected: 2, resolution: '640x480', width: 640, height: 480, capture: 9, devices: 3,
}
const device = { kind: 'device', capture: 9, devices: 3, index: 1, resolution: '1920x1080' } as const
const control = { kind: 'configure', value: settings } as const
const envelope = { v: 1, session, generation: 3, control }
const read = (message: unknown) => readCameraMessage(JSON.stringify(message), session, 3)

describe('Канал управления камерой', () => {
  it('передаёт настройки, проверенные отчёты и команды только в своей паре и текущем поколении', () => {
    const commands: CameraCommand[] = [
      { kind: 'winkTest', capture: 0 }, { kind: 'calibrate', capture: 9 },
      { kind: 'reset', capture: 9 }, { kind: 'stopCamera', capture: 9 },
      control, device, { ...device, index: -1 },
    ]
    for (const command of [...commands, { kind: 'camera', value: report } as const, { kind: 'layout', value: layout } as const]) {
      const raw = cameraMessage(session, 3, command)!
      expect(readCameraMessage(raw, session, 3)).toEqual(command)
      expect(readCameraMessage(raw, session, 4)).toBeUndefined()
      expect(readCameraMessage(raw, 'b'.repeat(22), 3)).toBeUndefined()
      expect(parseRequest(raw)).toBeFalsy()
    }
  })

  it('не допускает лишние поля, подмену версии и ошибочные пакеты', () => {
    expect(cameraMessage('short', 3, control)).toBeNull()
    expect(cameraMessage(session, 0, control)).toBeNull()
    expect(cameraMessage(session, 3, { ...control, value: { ...settings, smoothing: NaN } })).toBeNull()
    expect(readCameraMessage('{', session, 3)).toBeUndefined()
    expect(readCameraMessage(' '.repeat(1024) + JSON.stringify(envelope), session, 3)).toBeUndefined()
    for (const invalid of [null, [], { ...envelope, v: 2 }, { ...envelope, command: control },
      { ...envelope, generation: '3' }, { ...envelope, session: null }]) {
      expect(read(invalid)).toBeUndefined()
    }
  })

  it('не принимает удалённый запуск, расширение согласия, имена устройств или значения вне диапазона', () => {
    const forbidden = [
      { kind: 'startCamera', capture: 9 }, { kind: 'allow', capture: 9 },
      { kind: 'calibrate' }, { kind: 'stopCamera', capture: -1 }, { kind: 'reset', capture: 1.5 },
      { ...device, capture: 0 }, { ...device, index: 16 }, { ...device, index: -2 }, { ...device, devices: -1 },
      { ...device, resolution: '800x600' }, { ...device, deviceId: 'private' },
      ...[{ mirror: 1 }, { smoothing: 101 }, { smoothing: -1 }, { smoothing: 0.4 }, { allowed: true }]
        .map(fields => ({ ...control, value: { ...settings, ...fields } })),
      ...[{ x: 31 }, { y: -31 }, { size: 69 }, { size: 131 }, { x: 0.5 }, { image: 'private' }]
        .map(fields => ({ kind: 'layout', value: { ...layout, eyes: { ...layout.eyes, ...fields } } })),
      ...[{ choices: ['private'] }, { choices: Array(17).fill('front') }, { selected: 3 }, { width: -1 },
        { state: 'pending' }, { allowed: 'true' }, { label: 'private' }, { capture: Number.MAX_SAFE_INTEGER + 1 }]
        .map(fields => ({ kind: 'camera', value: { ...report, ...fields } })),
    ]
    for (const invalid of forbidden) expect(read({ ...envelope, control: invalid })).toBeUndefined()
  })
})
