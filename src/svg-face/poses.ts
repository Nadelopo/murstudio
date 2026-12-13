import type { FacePose } from '../core/face'

const neutral: FacePose = {
  x: 0, y: 0, roll: 0, blinkLeft: 0, blinkRight: 0, smileLeft: 0, smileRight: 0, jaw: 0,
}

export const poses = {
  'В покое': neutral,
  'Подмигнуть слева': { ...neutral, blinkLeft: 1 },
  'Подмигнуть справа': { ...neutral, blinkRight: 1 },
  'Улыбнуться': { ...neutral, smileLeft: 1, smileRight: 1 },
  'Открыть рот': { ...neutral, jaw: 1 },
  'Взгляд влево': { ...neutral, gazeX: -1 },
  'Взгляд вправо': { ...neutral, gazeX: 1 },
  'Взгляд вверх': { ...neutral, gazeY: -1 },
  'Взгляд вниз': { ...neutral, gazeY: 1 },
  'Поднять левую бровь': { ...neutral, browLeft: 1 },
  'Поднять правую бровь': { ...neutral, browRight: 1 },
  'Наклонить голову': { ...neutral, x: .045, y: .04, roll: .25 },
}
export type Pose = keyof typeof poses
export const poseNames = Object.keys(poses) as Pose[]
