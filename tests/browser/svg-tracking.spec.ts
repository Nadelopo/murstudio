import { test, expect } from './fixture'
import { FaceAnimator, measureFace } from '../../src/core/face'

// Сравниваем две независимые оценки на одних и тех же кадрах. Синтетическая
// камера сдвигает только радужки или одну бровь на первом тайле демо.
test('локальная модель различает взгляд в стороны и подъём каждой брови', async ({ page }) => {
  test.setTimeout(50000)
  const library = 'node_modules/@mediapipe/tasks-vision/'
  const files = {
    'vision.mjs': library + 'vision_bundle.mjs',
    'vision.js': library + 'wasm/vision_wasm_internal.js',
    'vision.wasm': library + 'wasm/vision_wasm_internal.wasm',
    'face.task': 'public/models/face_landmarker.task',
    'tiles.png': 'src/media/expressions.png',
  }
  await page.route('/sample', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  for (const [file, path] of Object.entries(files)) {
    await page.route('/' + file, route => route.fulfill({ path }))
  }

  await page.goto('/sample')
  const samples = await page.evaluate(async () => {
    const url = (file: string) => new URL(file, location.href).href
    const fetchResource = window.fetch.bind(window)
    window.fetch = (input, init) => {
      const request = new Request(input, init)
      if (request.method !== 'GET' || ![url('face.task'), url('vision.wasm')].includes(request.url)) {
        return Promise.reject(new Error('В тесте разрешены только локальные модель и WASM'))
      }

      return fetchResource(request, { redirect: 'error' })
    }

    const { FaceLandmarker }: typeof import('@mediapipe/tasks-vision') = await import(url('vision.mjs'))
    const model = await FaceLandmarker.createFromOptions({
      wasmLoaderPath: url('vision.js'),
      wasmBinaryPath: url('vision.wasm'),
    }, {
      baseOptions: { modelAssetPath: url('face.task'), delegate: 'CPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
    })
    const image = new Image()
    image.src = '/tiles.png'
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 512
    const ctx = canvas.getContext('2d')!
    let time = 0

    function sample(dx = 0, dy = 0, brow = 0, tile = 0, roll = 0) {
      ctx.resetTransform()
      ctx.translate(256, 256)
      ctx.rotate(roll)
      ctx.translate(-256, -256)
      ctx.drawImage(image, (tile % 3) * 512, Math.floor(tile / 3) * 512, 512, 512, 0, 0, 512, 512)
      if (dx || dy) {
        for (const x of [185, 335]) {
          ctx.save()
          ctx.beginPath()
          ctx.ellipse(x, 199, 31, 13, 0, 0, Math.PI * 2)
          ctx.clip()
          ctx.drawImage(image, x - 46, 178, 92, 42, x - 46 + dx, 178 + dy, 92, 42)
          ctx.restore()
        }
      }
      if (brow) {
        ctx.drawImage(image, brow, 130, 113, 48, brow, 112, 113, 48)
        ctx.drawImage(image, brow, 124, 113, 12, brow, 160, 113, 14)
      }

      // Даём фильтру VIDEO стабилизироваться после смены положения.
      for (let i = 0; i < 6; i++) {
        model.detectForVideo(canvas, time += 67)
      }
      const { faceLandmarks, faceBlendshapes } = model.detectForVideo(canvas, time += 67)
      const scores = Object.fromEntries(faceBlendshapes[0].categories.map(c => [c.categoryName, c.score]))
      return { scores, points: faceLandmarks[0], width: canvas.width, height: canvas.height }
    }

    try {
      return {
        neutral: sample(), left: sample(-12), right: sample(12), up: sample(0, -6), down: sample(0, 6),
        browLeft: sample(0, 0, 115), browRight: sample(0, 0, 287),
        closed: sample(0, 0, 0, 3), smile: sample(0, 0, 0, 5), roll: sample(0, 0, 0, 0, .23),
      }
    } finally {
      model.close()
    }
  })

  const animator = new FaceAnimator()
  animator.calibrate(measureFace(samples.neutral)!)
  const estimates = Object.entries(samples).map(([name, sample]) => {
    const { scores } = sample
    const { gazeX, gazeY, browLeft, browRight } = measureFace(sample)!.expression
    return {
      name, gazeX, gazeY, browLeft, browRight,
      scoreX: (scores.eyeLookInRight - scores.eyeLookOutRight + scores.eyeLookOutLeft - scores.eyeLookInLeft) / 2,
      scoreY: (scores.eyeLookDownRight + scores.eyeLookDownLeft - scores.eyeLookUpRight - scores.eyeLookUpLeft) / 2,
    }
  })
  const rounded = JSON.stringify(estimates, (_, v) => typeof v === 'number' ? +v.toFixed(3) : v)
  console.log('Радужки и коэффициенты модели', rounded)
  expect(estimates.every(({ scoreX, scoreY }) => Number.isFinite(scoreX) && Number.isFinite(scoreY))).toBe(true)
  const pose = (name: keyof typeof samples, mirror = false) =>
    animator.step(measureFace(samples[name])!, 0, { mirror, smoothing: 0 })

  expect(pose('neutral')).toMatchObject({ gazeX: 0, gazeY: 0, browLeft: 0, browRight: 0 })
  expect(pose('left').gazeX).toBeLessThan(-.4)
  expect(pose('right').gazeX).toBeGreaterThan(.4)
  expect(pose('left', true).gazeX).toBeGreaterThan(.4)
  expect(pose('right', true).gazeX).toBeLessThan(-.4)
  expect(pose('up').gazeY).toBeLessThan(0)
  expect(pose('down').gazeY).toBeGreaterThan(0)
  expect(pose('browLeft').browLeft).toBeGreaterThan(.1)
  expect(pose('browRight').browRight).toBeGreaterThan(.1)
  expect(pose('browLeft', true).browRight).toBeGreaterThan(.1)
  expect(pose('browRight', true).browLeft).toBeGreaterThan(.1)
  expect(pose('closed').blinkLeft).toBeGreaterThan(.45)
  expect(pose('closed')).toMatchObject({ gazeX: 0, gazeY: 0 })
  expect(pose('roll')).toMatchObject({ gazeX: 0, gazeY: 0 })
})
