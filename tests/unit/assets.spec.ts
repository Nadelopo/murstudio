import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'

const local = createRequire(import.meta.url)

it('поставляет проверенную локальную модель Face Landmarker, float16 v1', () => {
  const task = readFileSync('public/models/face_landmarker.task')
  expect(createHash('sha256').update(task).digest('hex')).toBe(
    '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  )

  for (const part of ['face_detector', 'face_landmarks_detector', 'face_blendshapes']) {
    expect(task.includes(part + '.tflite')).toBe(true)
  }
})

it('использует WASM и загрузчик из одной локальной версии MediaPipe', () => {
  const base = '@mediapipe/tasks-vision/vision_wasm_module_internal'
  const wasm = readFileSync(local.resolve(base + '.wasm'))
  expect([...wasm.subarray(0, 4)]).toEqual([0, 97, 115, 109])
  const loader = readFileSync(local.resolve(base + '.js'), 'utf8')
  expect(loader).toContain(createHash('sha256').update(wasm).digest('hex'))
})
