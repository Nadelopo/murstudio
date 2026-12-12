import { expect, it } from 'vitest'
import { summarize } from '../support/measure'
import type { Stamp } from '../support/sampling'

const from = 10000

function stamp(id: number, offset: number, bytes: number, pixels = false): Stamp {
  return { id, time: from + offset, bytes, pixels, age: 20, worker: 7 }
}

function measure(sent: Stamp[], arrived: Stamp[], renders: number[] = [], masks: number[] = []) {
  const empty = { sent: [], arrived: [], renders: [], masks: [], lost: 0 }
  return summarize({ ...empty, sent }, { ...empty, arrived, renders, masks }, 1,
    { total: 100, idle: 20 }, { total: 300, idle: 170 }, from)
}

it('SSE учитывает сглаживание в объёме вывода, задержки считает по первой паре каждой метки', () => {
  const result = measure([
    stamp(1, 100, 100), { ...stamp(1, 133, 100), worker: 99 }, stamp(2, 200, 100), stamp(3, 300, 100),
  ], [
    stamp(1, 104, 20), stamp(1, 166, 24), stamp(2, 205, 32), stamp(3, 320, 40),
  ])
  expect(result.bytes).toBe(116)
  expect(result.motion).toMatchObject({
    sent: 3, received: 3, paired: 3, worker: { max: 7 },
    delivery: { min: 4, p50: 5, p95: 20, max: 20 },
    age: { min: 24, p50: 25, p95: 40, max: 40 },
  })
  expect(result.maskGaps).toBeNull()
})

it('RTC разделяет позу и WebP с одним номером, считает только полученные байты и не приписывает вырезам Worker', () => {
  const result = measure([
    stamp(9, 120, 17), { ...stamp(9, 145, 800, true), age: 45 }, stamp(10, 190, 900, true),
  ], [
    stamp(8, 10, 105), stamp(9, 126, 17), stamp(9, 163, 800, true),
  ])
  expect(result.bytes).toBe(922)
  expect(result.motion).toMatchObject({
    sent: 1, received: 2, paired: 1, delivery: { p50: 6 }, age: { p50: 26 }, worker: { p50: 7 },
  })
  expect(result.fragments).toMatchObject({
    sent: 2, received: 1, paired: 1, delivery: { p50: 18 }, age: { p50: 63 }, worker: null,
  })
  expect(result.pairedFps).toBe(1)
  expect(result.receivedFps).toBe(2)
})

it('считает паузы от 300 мс на обоих краях окна, включая обрыв до окончания замера', () => {
  const sent = [stamp(1, 295, 15), stamp(2, 495, 15), stamp(3, 695, 15)]
  const arrived = [stamp(1, 300, 15), stamp(2, 500, 15), stamp(3, 700, 15)]
  const result = measure(sent, arrived, [from + 299, from + 598], [from + 200, from + 401])
  expect(result.motion.gaps).toEqual({ max: 300, stalls: 2 })
  expect(result.drawGaps).toEqual({ max: 402, stalls: 1 })
  expect(result.maskGaps).toEqual({ max: 599, stalls: 1 })
})
