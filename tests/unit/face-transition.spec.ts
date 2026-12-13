import { expect, it } from 'vitest'
import { FaceTransition, restingPose } from '../../src/core/faceTransition'

const raised = { ...restingPose, roll: .3, x: .06, jaw: 1, gazeX: -.8, browRight: 1, blinkLeft: 1 }

it('плавно возвращает все черты к покою и догоняет текущую позу без перезапуска на каждом кадре', () => {
  const movement = new FaceTransition()
  expect(movement.track(raised, 0)).toEqual(raised)
  movement.lose(raised, 70, 300)
  expect(movement.idle(70)).toEqual(raised)
  const halfway = movement.idle(160)!
  expect(halfway).toMatchObject({ roll: .15, x: .03, jaw: .5, gazeX: -.4, browRight: .5, blinkLeft: .5 })
  expect(movement.idle(250)).toEqual(restingPose)
  expect(movement.track(raised, 500)).toEqual(restingPose)
  expect(movement.track(raised, 590).jaw).toBeCloseTo(.5)
  const current = { ...raised, roll: -.2 }
  expect(movement.track(current, 680)).toEqual(current)
  expect(movement.track(restingPose, 690)).toEqual(restingPose)
})

it('при короткой потере начинает возврат из текущей позы, повтор пропуска не сдвигает срок', () => {
  const movement = new FaceTransition()
  movement.lose(raised, 200, 300)
  const middle = movement.idle(250)!
  expect(middle.jaw).toBeCloseTo(.5)
  movement.lose(middle, 250, 400)
  expect(movement.idle(260)!.jaw).toBeLessThan(.4)
  const current = movement.idle(270)!
  expect(movement.track(raised, 270)).toEqual(current)
  expect(movement.track(raised, 300).jaw).toBeGreaterThan(current.jaw)
  movement.reset()
  expect(movement.idle(350)).toBeUndefined()
  expect(movement.track(raised, 350)).toEqual(raised)
})
