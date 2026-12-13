import { CaptureSession, type SessionView } from './core/session'
import { FaceAnimator, measureFace, type FaceMeasurement } from './core/face'
import { FaceTransition } from './core/faceTransition'
import { Freshness, lifetime } from './core/frames'
import { VoiceAnimator } from './core/voice'
import { demoFrame } from './core/demo'
import { createCamera } from './media/camera'
import { createMicrophone } from './media/microphone'
import { createDemoImage } from './media/demo-image'
import { createScene, type Drawing } from './scene/render'
import { PerformanceMeter, type Metrics } from './core/metrics'
import type { Settings } from './core/settings'
import type { ReactionFrame } from './obs/protocol'

export type Calibration = Pick<FaceMeasurement, 'motion' | 'expression'>

type Display = {
  status(view: SessionView): void
  level(value: number): void
  tracking(found: boolean): void
  calibrated(value: boolean): void
  demoError(): void
  metrics(value: Metrics): void
  frozen(value: boolean): void
  frame?(drawing: Drawing, captureTime: number | null, reactions: ReactionFrame | undefined, masked: boolean): void
}

export function createStudio(root: SVGSVGElement, settings: Settings, ui: Display) {
  const scene = createScene(root)
  const meter = new PerformanceMeter(ui.metrics)
  const face = new FaceAnimator()
  const transition = new FaceTransition()
  const idleDeadline = new Freshness(() => paintIdle(performance.now()))
  const voice = new VoiceAnimator()
  const demoImage = createDemoImage()
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let microphone: ReturnType<typeof createMicrophone> | undefined
  let camera: ReturnType<typeof createCamera> | undefined
  let latest: FaceMeasurement | undefined
  let captureTime: number | null = null
  let masked = false
  let origin: Calibration | undefined
  let activeLabel = ''
  let nextPaint = 0
  let nextDemo = 0
  let demoStart = 0
  let requestId = 0
  let previous: SessionView | undefined

  function clearFace() {
    idleDeadline.cancel()
    transition.reset()
    latest = undefined
    captureTime = null
    masked = false
    face.resetMotion()
    scene.clear()
    ui.tracking(false)
  }

  function paintIdle(now: number) {
    const pose = transition.idle(now)
    if (pose) scene.pose(pose)
    if (!transition.moving) {
      idleDeadline.cancel()
      captureTime = null
    }
  }

  function missing() {
    if (!latest || captureTime === null) return

    transition.lose(scene.drawing().pose, performance.now(), captureTime + lifetime)
    latest = undefined
    masked = false
    scene.unmask()
    scene.reactions.reset()
    face.resetMotion()
    // Пустые кадры подтверждают работу камеры, но не продлевают
    // последнюю позу, даже если браузер приостановил отрисовку.
    idleDeadline.update(captureTime)
    ui.tracking(false)
  }

  function resetCalibration() {
    origin = undefined
    face.reset()
    ui.calibrated(false)
  }

  function receive(measurement: FaceMeasurement, time: number, image?: CanvasImageSource) {
    const { mode, source } = session.view
    if (mode === 'voice' || (source !== 'camera' && source !== 'demo')) return

    // Уголки глаз могут быть видны, когда край маски уже за кадром.
    // В таком случае жива числовая поза, но нельзя повторять старые пиксели.
    if (mode === 'cutout' && image) {
      scene.cutout(measurement, image, settings)
      masked = true
    } else if (masked) {
      scene.unmask()
      masked = false
    }
    if (!latest) {
      idleDeadline.cancel()
      scene.pose(transition.track(face.step(measurement, time, settings.face), performance.now()))
    }

    latest = measurement
    captureTime = time
    ui.tracking(true)
  }

  function paint(now: number) {
    requestId = requestAnimationFrame(paint)
    if (now + 1 < nextPaint) return

    nextPaint = Math.max(nextPaint + 1000 / 30, now + 1000 / 60)
    meter.tick(now)
    const { mode, source } = session.view
    let reactions: ReactionFrame | undefined

    if (mode === 'voice') {
      const samples = source === 'demo' ? voice.demo(now) : microphone?.read()
      if (!samples) return

      const { jaw, blink, shake, level, speech, shout } = voice.step(samples, now, settings.voice)
      scene.voice(jaw, blink, motion.matches ? shake * 0.16 : shake, now)
      reactions = scene.reactions.drive(scene.drawing().pose, now, { speech, shout })
      ui.level(level)
    } else if (source === 'demo' && now + 1 >= nextDemo) {
      nextDemo = Math.max(nextDemo + 1000 / 15, now + 1000 / 30)
      const frame = demoFrame(now - demoStart)
      const measurement = measureFace(frame.sample)
      if (!measurement) {
        clearFace()
        return
      }

      try {
        const image = mode === 'cutout' ? demoImage.render(frame) : undefined
        if (image === null) return

        receive(measurement, now, image)
      } catch {
        session.stop()
        ui.demoError()
      }
    }

    // Вставки обновляются в момент получения снимка. Движение головы
    // сглаживается на каждом такте отрисовки, независимо от скорости Worker.
    if (latest) {
      const pose = face.step(latest, now, settings.face)
      scene.pose(transition.track(pose, now))
      reactions = scene.reactions.drive(pose, now)
    } else if (transition.moving) {
      paintIdle(now)
    }
    ui.frame?.(scene.drawing(), captureTime, reactions, masked)
  }

  const session = new CaptureSession({
    request: constraints => navigator.mediaDevices.getUserMedia(constraints),
    open(mode, stream, fail) {
      activeLabel = stream.getTracks()[0]?.label ?? ''
      if (mode === 'voice') {
        microphone = createMicrophone(stream)
        return microphone
      }

      camera = createCamera(stream, {
        receive, missing, clear: clearFace, fail, metrics: (w, h, delay) => meter.sample(w, h, delay),
        frozen: ui.frozen,
      })
      return camera
    },
    change(view, keepCamera) {
      cancelAnimationFrame(requestId)
      clearFace()
      voice.reset()
      ui.level(0)
      meter.reset(performance.now())
      if (view.source !== 'camera') ui.frozen(false)
      if (view.source !== 'camera' && view.source !== 'microphone') activeLabel = ''

      const keepDemo = view.source === 'demo' && previous?.source === 'demo' &&
        view.mode !== 'voice' && previous.mode !== 'voice'
      if (!keepCamera && !keepDemo) {
        resetCalibration()
        demoStart = performance.now()
      }
      if (view.source !== 'microphone') {
        microphone = undefined
      }
      if (view.source === 'camera') {
        camera?.setMode(view.mode === 'cutout')
      } else {
        camera = undefined
      }

      previous = view
      ui.status(view)
      if (view.source === 'demo' || view.source === 'microphone' || view.source === 'camera') {
        nextPaint = nextDemo = performance.now()
        requestId = requestAnimationFrame(paint)
      }
    },
  })

  session.demo()
  return {
    session,
    scene,
    resetDrawing() {
      if (camera) {
        camera.setMode(session.view.mode === 'cutout')
      } else {
        clearFace()
      }
    },
    get deviceLabel() { return activeLabel },
    get calibration() { return origin },
    resetCalibration,
    calibrate(value: Calibration | undefined = latest) {
      if (!value) return

      origin = { motion: value.motion, expression: value.expression }
      face.calibrate(origin)
      ui.calibrated(true)
    },
    dispose() {
      session.stop()
    },
  }
}
