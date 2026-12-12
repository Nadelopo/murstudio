import type { FaceMeasurement } from '../core/face'

export type FrameRequest = {
  bitmap: ImageBitmap
  time: number
  cutout: boolean
}

export type TrackerMessage =
  | { kind: 'ready' }
  | { kind: 'error' }
  | { kind: 'frame-error' }
  | { kind: 'duplicate' }
  | {
    kind: 'result'
    face: FaceMeasurement | null
    bitmap?: ImageBitmap
  }
