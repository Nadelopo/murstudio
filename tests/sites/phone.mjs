// Node 24, standalone Sites Worker HTTPS preview with a disposable DB by default.
// node tests/sites/phone.mjs https://localhost:port
// --avatar selects Мимика explicitly. --hosted must be passed separately to enable the exact published site.
import { chromium, expect as baseExpect } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import jsQR from 'jsqr'
import { button, canvasPixels, inspectCamera, show, syntheticCamera } from '../browser/synthetic-camera.ts'

const expect = baseExpect.configure({ timeout: 17000 })
const fixture = fileURLToPath(new URL('../../src/media/expressions.png', import.meta.url))
const photo = '/__test/expressions.png'
const origin = process.argv[2] ?? ''
const options = process.argv.slice(3)
const hosted = options.includes('--hosted')
const bridge = options.includes('--bridge')
const fault = bridge || options.includes('--no-route')
const seen = new Set()
const previewSessions = new Set()
const outputSessions = new Set()
const issues = new Set()
const counts = { signal: 0, controlBytes: 0 }
let browser
let ownerContext
let createdScene
let stage = 'origin'

function step(name) {
  stage = name
  console.log('STEP', name)
}

function check(ok, label) {
  if (!ok) {
    issues.add(label)
    throw new Error('test failed')
  }
}

// Protocol allowlist. Reject even an unknown field on a known command.
const shapes = {
  create: ['character'], set: ['character'], invite: [], retry: [], deskRetry: [], rotate: [], delete: [], stop: [],
  owner: ['key','scene'], viewer: ['key','scene','binding'], join: ['key','scene'], resume: ['key','scene'],
  retire: ['key','scene'], decide: ['role','id','accept','mode'], revoke: ['role'], lease: ['session','nonce'],
  signal: ['session','description'], deskSignal: ['session','description'], status: ['session','connected','camera'],
  previewEnable: [], previewRetry: [], previewSignal: ['session','description'],
  phoneMode: ['mode'], desktop: ['source','mode','expected'], appearance: ['tag'],
}

function control(request) {
  const body = request.postData()
  if (!body || body.length > 65536 || /data:image|;base64,|"image"|"bitmap"|"landmarks"|m=audio|m=video/i.test(body)) return false
  try {
    const data = JSON.parse(body)
    if (Object.keys(data).sort().join() !== 'close,messages,recoveryHash,scene,token' ||
        typeof data.close !== 'boolean' || !/^[\w-]{43}$/.test(data.token) ||
        (data.scene !== null && !/^[\w-]{22}$/.test(data.scene)) ||
        (data.recoveryHash !== null && !/^[a-f0-9]{64}$/.test(data.recoveryHash)) ||
        !Array.isArray(data.messages) || data.messages.length > 8) return false
    for (const msg of data.messages) {
      if (!Object.hasOwn(shapes, msg.type)) return false
      seen.add(msg.type)
      if (msg.type === 'previewSignal') previewSessions.add(msg.session)
      if (msg.type === 'signal') {
        outputSessions.add(msg.session)
        if (msg.description.type === 'answer') counts.directAnswers = (counts.directAnswers ?? 0) + 1
      }
      for (const [k,v] of Object.entries(msg)) {
        if (k === 'type') continue
        if (!shapes[msg.type].includes(k)) return false
        if (k === 'tag') {
          if (v !== null && (typeof v !== 'string' || !/^[a-f0-9]{32}$/.test(v))) return false
        } else if (k === 'description') {
          if (Object.keys(v).sort().join() !== 'sdp,type' || !['offer','answer'].includes(v.type) ||
              !/^m=application /m.test(v.sdp) || /^m=(?!application )/m.test(v.sdp)) return false
        } else if (typeof v === 'string' ? v.length > 43 : typeof v !== 'boolean' && !Number.isSafeInteger(v)) return false
      }
    }
    counts.signal++
    counts.controlBytes += Buffer.byteLength(body)
    return true
  } catch {
    return false
  }
}

async function createPage(width, height, phone = false) {
  const context = await browser.newContext({
    baseURL: origin, viewport: { width, height }, permissions: [], serviceWorkers: 'block',
    isMobile: phone, hasTouch: phone, ignoreHTTPSErrors: !hosted, acceptDownloads: false,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(18000)
  context.setDefaultTimeout(18000)
  page.on('pageerror', () => issues.add('page-error'))
  page.on('websocket', () => issues.add('unexpected-websocket'))
  page.on('requestfailed', req => {
    if (req.resourceType() !== 'document') return
    const code = req.failure()?.errorText.match(/^net::(ERR_[A-Z_]+)/)?.[1]
    issues.add(code ?? 'navigation')
  })
  page.on('response', r => {
    if (new URL(r.url()).pathname === '/signal' && !r.ok()) issues.add('signal-http-' + r.status())
    if (r.request().resourceType() === 'document' && !r.ok()) issues.add('document-http-' + r.status())
  })
  await context.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue()
    // The hosting edge can insert its own same-origin browser challenge on each page.
    if (hosted && url.origin === origin && url.pathname.startsWith('/cdn-cgi/challenge-platform/') &&
        ['script', 'xhr', 'fetch'].includes(req.resourceType()) && ['GET', 'POST'].includes(req.method())) {
      counts.edge = (counts.edge ?? 0) + 1
      return route.continue()
    }
    if (url.origin === origin && !url.search && !url.hash) {
      if (req.method() === 'GET') {
        if (phone && url.pathname === photo) return route.fulfill({ path: fixture, contentType: 'image/png' })
        if (['/','/obs','/phone','/mark.svg','/favicon.ico','/models/face_landmarker.task'].includes(url.pathname) ||
          /^\/assets\/[\w.-]+$/.test(url.pathname)) return route.continue()
      }
      if (req.method() === 'POST' && url.pathname === '/signal' && control(req)) return route.continue()
      if (req.method() === 'HEAD' && url.pathname === '/phone') return route.continue()
    }
    if (url.origin === origin) console.log('UNEXPECTED', req.method(), req.resourceType(),
      url.pathname.replace(/[a-zA-Z0-9_-]{18,}/g,'…').slice(0,65), url.search.length, url.hash.length)
    issues.add(url.origin !== origin ? 'external' : url.pathname === '/signal' ? 'unexpected-control' : 'unexpected-request')
    return route.abort('blockedbyclient')
  })

  if (phone) await syntheticCamera(page, photo, '#d7d4d2')
  await context.addInitScript(({ isPhone, bridge, fault }) => {
    const audit = window.audit = {
      forbidden: 0, peers: [], poses: 0, fragments: 0, streak: 0, consent: false, pongs: 0,
      sessionPoses: {}, fragmentSessions: new Set(), cameraSessions: new Set(), layoutSessions: new Set(),
      commandSessions: new Set(), snapshots: 0, deskFrames: 0, deskImages: 0, clears: 0,
      losses: 0, afterConsentLosses: 0, afterConsentPoses: 0, generationPoses: 0, encodes: 0,
    }
    const forbid = () => { audit.forbidden++; throw new Error('blocked') }
    const devices = navigator.mediaDevices
    if (devices) {
      Object.defineProperty(devices, 'enumerateDevices', { value: async () => isPhone ?
        [{ kind: 'videoinput', deviceId: 'front', label: 'Фронтальная' }] : [] })
      if (!isPhone) Object.defineProperty(devices, 'getUserMedia', { value: forbid })
      Object.defineProperty(devices, 'getDisplayMedia', { value: forbid })
    }
    audit.hiddenCandidates = 0
    const keys = (value, names) => Object.keys(value).sort().join() === names
    const int = (n, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max
    const pose = value => keys(value, 'blinkLeft,blinkRight,jaw,roll,smileLeft,smileRight,x,y') &&
      Object.values(value).every(Number.isFinite)
    const layout = value => keys(value, 'eyes,mouth') && Object.values(value).every(mask =>
      keys(mask, 'size,x,y') && int(mask.size, 70, 130) && int(mask.x, -30, 30) && int(mask.y, -30, 30))
    const camera = v => keys(v, 'allowed,calibrated,capture,choices,devices,height,resolution,selected,state,unsupported,width') &&
      ['off','loading','error','searching','frozen','tracking'].includes(v.state) &&
      [v.allowed, v.calibrated, v.unsupported].every(b => typeof b === 'boolean') &&
      Array.isArray(v.choices) && v.choices.length <= 16 && v.choices.every(c => ['front','back','unknown'].includes(c)) &&
      int(v.selected, -1, v.choices.length - 1) && int(v.capture, 0) && int(v.devices, 0) && int(v.width, 0, 16384) && int(v.height, 0, 16384) &&
      ['320x240','640x480','1280x720','1920x1080'].includes(v.resolution)
    const desk = new WeakSet()
    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      constructor(config) {
        if (config?.iceServers?.length) forbid()
        super(config)
        this.addTrack = this.addTransceiver = this.addStream = forbid
        audit.peers.push(this)
      }
      createDataChannel(label, options) {
        const channel = super.createDataChannel(label, options)
        if (isPhone && label === 'mur-v1') {
          channel.addEventListener('message', ({ data }) => {
            if (typeof data !== 'string' || data.length > 1024) forbid()
            const item = JSON.parse(data)
            if (!item.control) return
            if (item.v !== 1 || !keys(item, 'control,generation,session,v') || !int(item.generation, 1)) forbid()
            audit.commandSessions.add(item.session)
            const c = item.control
            if (c.kind === 'configure') {
              const v = c.value
              if (!keys(c, 'kind,value') || !keys(v, 'eyes,mirror,mouth,smoothing') ||
                  typeof v.mirror !== 'boolean' || !int(v.smoothing, 0, 100) || !layout({eyes:v.eyes,mouth:v.mouth})) forbid()
              audit.configuration = v
            } else if (c.kind === 'device') {
              if (!keys(c, 'capture,devices,index,kind,resolution') || !int(c.capture, 1) || !int(c.devices, 0) ||
                  !int(c.index, -1, 15) || !['320x240','640x480','1280x720','1920x1080'].includes(c.resolution)) forbid()
            } else if (!['reset','calibrate','winkTest','stopCamera'].includes(c.kind) ||
                !keys(c, 'capture,kind') || !int(c.capture, 0)) forbid()
          })
        }
        if (options?.negotiated && [0,1].includes(options.id)) {
          desk.add(this)
          if (bridge && location.pathname === '/obs' && options.id === 1) {
            // The desktop bridge is unordered and can split one frame into several SCTP messages.
            const pending = new Map()
            channel.addEventListener('message', ({data}) => {
              if (!(data instanceof ArrayBuffer) || !int(data.byteLength, 21, 16384)) forbid()
              const view = new DataView(data)
              const serial = view.getUint32(0)
              const size = view.getUint32(4)
              const offset = view.getUint32(8)
              const time = view.getFloat64(12)
              if (!serial || !Number.isFinite(time) || !int(size, 1, 256 * 1024) ||
                  offset % 16364 || data.byteLength !== 20 + Math.min(16364, size - offset)) forbid()
              const frame = pending.get(serial) ?? { time, bytes: new Uint8Array(size), offsets: new Set(), received: 0 }
              if (frame.time !== time || frame.bytes.length !== size || frame.offsets.has(offset)) forbid()
              frame.offsets.add(offset)
              frame.bytes.set(new Uint8Array(data, 20), offset)
              frame.received += data.byteLength - 20
              if (frame.received !== size) {
                pending.set(serial, frame)
                if (pending.size > 16) pending.delete(pending.keys().next().value)
                return
              }
              pending.delete(serial)
              const msg = JSON.parse(new TextDecoder().decode(frame.bytes))
              if (!int(msg.generation, 1)) forbid()
              if (keys(msg, 'clear,generation') && msg.clear === true) {
                audit.clears++
                return
              }
              if (!int(msg.left, 1, 300) || !pose(msg.pose)) forbid()
              if (keys(msg, 'generation,layout,left,pose,webp')) {
                const bytes = atob(msg.webp)
                if (!layout(msg.layout) || bytes.slice(0,4) !== 'RIFF' || bytes.slice(8,12) !== 'WEBP' ||
                    bytes.length > 48 * 1024 - 48) forbid()
                audit.deskImages++
              } else if (!keys(msg, 'generation,left,pose')) forbid()
              audit.deskFrames++
            })
          }
        }
        return channel
      }
      get localDescription() {
        const description = super.localDescription
        if (!description) return description
        const noRoute = bridge
          ? location.pathname === '/obs' && description.type === 'answer' && !desk.has(this)
          : fault && isPhone && !window.probe.stream?.active
        if (!noRoute) return description
        if (/^a=candidate:/m.test(description.sdp)) audit.hiddenCandidates++
        return {type:description.type, sdp:description.sdp.replace(/^a=candidate:.*\r?\n/gm,'')}
      }
    }
    if (!isPhone) {
      const receive = RTCDataChannel.prototype.addEventListener
      window.RTCPeerConnection = class extends window.RTCPeerConnection {
        constructor(config) {
          super(config)
          this.addEventListener('datachannel', ({ channel }) => {
            if (channel.label === 'mur-webp-v1') {
              receive.call(channel, 'message', () => audit.snapshots++)
            }
            if (channel.label !== 'mur-v1') return
            receive.call(channel, 'message', e => {
              if (typeof e.data !== 'string' || e.data.length > 1024) forbid()
              // Loopback only. An earlier generation on the receiver ignores this first report.
              const race = audit.generationRace
              if (!race) return
              const { generation, control } = JSON.parse(e.data)
              if (control?.kind !== race.kind || generation <= race.previous) return
              if (!race.dropped) {
                race.dropped = generation
                e.stopImmediatePropagation()
              } else if (race.dropped === generation) race.recovered = true
            })
          })
        }
      }
      return
    }
    const stamps = new Map()
    HTMLCanvasElement.prototype.toBlob = new Proxy(HTMLCanvasElement.prototype.toBlob, {
      apply(fn, canvas, args) {
        if (args[1] === 'image/webp' && canvas.width === 480 && canvas.height === 112) audit.encodes++
        return Reflect.apply(fn, canvas, args)
      },
    })
    RTCDataChannel.prototype.send = new Proxy(RTCDataChannel.prototype.send, {
      apply(send, channel, args) {
        const [packet] = args
        if (typeof packet === 'string') {
          const item = JSON.parse(packet)
          if (channel.label !== 'mur-v1' || packet.length > 1024 || item.v !== 1 || !/^[\w-]{22}$/.test(item.session)) forbid()
          if (item.control) {
            if (!keys(item, 'control,generation,session,v') || !keys(item.control, 'kind,value') || !int(item.generation, 1)) forbid()
            const { kind, value } = item.control
            if (kind === 'camera' && camera(value)) {
              audit.cameraSessions.add(item.session)
              audit.report = value
              audit.reportGeneration = item.generation
            } else if (kind === 'layout' && layout(value)) {
              audit.layoutSessions.add(item.session)
            } else forbid()
            return Reflect.apply(send, channel, args)
          }
          if (!['pong','lost','pose','wink'].includes(item.kind) || !Number.isSafeInteger(item.seq)) forbid()
          const names = ['v','kind','session','seq', ...(item.kind === 'pong' ? ['sentAt','through'] : ['capturedAt'])]
          if (item.kind === 'pose') {
            names.push('pose')
            if (item.generation !== undefined) {
              if (!Number.isSafeInteger(item.generation)) forbid()
              names.push('generation')
            }
          }
          if (Object.keys(item).sort().join() !== names.sort().join() || !Number.isFinite(item.capturedAt ?? item.sentAt)) forbid()
          if (item.kind === 'pong') audit.pongs++
          if (item.kind === 'lost') {
            audit.streak = 0
            audit.losses++
            if (audit.consent) audit.afterConsentLosses++
          }
          if (item.kind === 'pose') {
            if (!pose(item.pose)) forbid()
            audit.poses++
            audit.streak++
            if (audit.consent) audit.afterConsentPoses++
            if (item.generation !== undefined) audit.generationPoses++
            audit.sessionPoses[item.session] = (audit.sessionPoses[item.session] ?? 0) + 1
            stamps.set([item.session, item.seq].join('/'), [item.generation, item.capturedAt].join('/'))
            stamps.delete([item.session, item.seq - 24].join('/'))
          }
        } else {
          if (!(packet instanceof ArrayBuffer) || !audit.consent || channel.label !== 'mur-webp-v1' ||
              channel.ordered || channel.maxRetransmits !== 0 || packet.byteLength > 48 * 1024 || packet.byteLength < 68) forbid()
          const data = new DataView(packet)
          const session = String.fromCharCode(...new Uint8Array(packet, 2, 22))
          const key = [data.getFloat64(24, true), data.getFloat64(40, true)].join('/')
          const stamp = stamps.get([session, data.getFloat64(32, true)].join('/'))
          if (data.getUint16(0) !== 0x4631 || stamp !== key ||
              String.fromCharCode(...new Uint8Array(packet, 56, 4)) !== 'WEBP') forbid()
          audit.fragments++
          audit.fragmentSessions.add(session)
          audit.last = packet
        }
        return Reflect.apply(send, channel, args)
      },
    })
    document.addEventListener('click', event => {
      const label = event.target.closest('button')?.innerText.trim()
      if (label === 'Включить камеру') audit.consent = true
      if (['Стоп','Только мимика','Выключить камеру'].includes(label)) audit.consent = false
    }, true)
  }, { isPhone: phone, bridge, fault })
  return page
}

async function visit(page, address, path) {
  const url = new URL(address)
  check(url.origin === origin && !url.username && !url.password && url.pathname === path &&
    !url.search && /^#[\w-]{22}\.[\w-]{43}$/.test(url.hash), 'private-link')
  await page.goto(address, { waitUntil: 'domcontentloaded' })
  await page.waitForURL(u => u.origin === origin && u.pathname === path && !u.hash)
}

async function decode(panel) {
  const data = await panel.locator('.qr canvas').evaluate(canvas => {
    const { width, height } = canvas
    const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data
    let bytes = ''
    for (let i = 0; i < rgba.length; i += 8192) bytes += String.fromCharCode(...rgba.slice(i, i + 8192))
    return { width, height, image: btoa(bytes) }
  })
  const code = jsQR(new Uint8ClampedArray(Buffer.from(data.image, 'base64')), data.width, data.height)
  check(!!code?.data, 'invalid-qr')
  return code.data
}

async function verifyPeer(page) {
  check(await page.evaluate(() => window.audit.forbidden === 0 && window.audit.peers.length > 0 &&
    window.audit.peers.every(p => !p.getSenders().length && !p.getReceivers().length && !p.getTransceivers().length)), 'transport')
}

async function verify() {
  check(options.every(x => ['--avatar','--hosted','--no-route','--bridge'].includes(x)), 'options')
  if (hosted) check(!fault && origin === 'https://murstudio.firexvue.chatgpt.site', 'unexpected-host')
  else check(/^https:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/.test(origin) && new URL(origin).origin === origin, 'loopback-only')
  step('chrome')
  browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--disable-background-networking','--use-fake-device-for-media-stream'] })
  const panel = await createPage(1440, 900)
  const phone = await createPage(390, 844, true)
  let obs
  const hero = panel.locator('.character #cat')
  const screenshot = (page, name) => page.screenshot({ path: `test-results/sites/${bridge ? 'bridge' : fault ? 'no-route' : 'phone'}-${name}` + '.png',
    animations: 'disabled', fullPage: true, omitBackground: page === obs })
  step('source')
  await panel.goto('/')
  check(await panel.evaluate(() => localStorage.getItem('mur.web.owner') === null), 'fresh-owner')
  ownerContext = panel.context()
  await button(panel, options.includes('--avatar') ? 'Мимика' : 'Голос').click()
  await button(panel, 'Телефон').click()
  await expect(button(panel, 'Подключить по QR')).toBeEnabled()
  createdScene = await panel.evaluate(() => JSON.parse(localStorage.getItem('mur.web.owner'))?.scene)
  check(/^[\w-]{22}$/.test(createdScene), 'saved-owner')
  await expect(button(panel, 'Мимика')).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.locator('body')).not.toContainText('MUR_WEB_ORIGIN')
  await screenshot(panel, 'source')

  async function connectPhone() {
    await button(panel, 'Подключить по QR').click()
    await visit(phone, await decode(panel), '/phone')
    await button(phone, 'Подключиться').click()
    await expect(phone.locator('.phrase')).toBeVisible()
    await expect(panel.locator('.phrase')).toBeVisible()
    const phrase = await phone.locator('.phrase').textContent()
    check(phrase && phrase === await panel.locator('.phrase').textContent(), 'mismatch')
    await button(panel, 'Подтвердить телефон').click()
    if (!fault) await expect(phone.locator('.pill[role=status]')).toHaveText('В студии')
    await expect(panel.locator('main')).toHaveAttribute('data-source','phone')
    await expect(hero).toBeVisible()
    await expect(hero).toHaveAttribute('data-character','cat')
    if (!fault) await phone.waitForFunction(() => window.audit.pongs > 0)
    check((await inspectCamera(phone)).requests.length === 0, 'early-camera')
  }

  const mirror = panel.getByRole('checkbox', { name: 'Зеркально' })
  const slider = name => panel.getByRole('slider', { name, exact: true })
  const targets = () => obs ? [hero, obs] : [hero]

  async function camera(count, allowed = true) {
    await show(phone, 0)
    await expect(button(phone, 'Включить камеру')).toBeEnabled()
    await expect(phone.locator('#camera-grant')).toContainText(/Живое лицо.*глаз.*рта.*студию.*OBS/)
    await expect(button(phone, 'Только мимика')).toBeEnabled()
    await button(phone, allowed ? 'Включить камеру' : 'Только мимика').click()
    await expect(button(phone, 'Выключить камеру')).toBeEnabled({ timeout: 45000 })
    await expect(button(phone, 'Стоп')).toBeEnabled()
    await expect(phone.getByRole('heading', { name: 'Управление на ПК' })).toBeVisible()
    if (!allowed) await expect(phone.locator('.camera-mode')).toContainText('только мимики')
    await expect(phone.locator('input[type=range], input[type=checkbox], select, .fitting-strip')).toHaveCount(0)
    await expect(phone.getByRole('button', { name: /Калибровать|Зеркало|Скрыть лицо|Показать глаза/ })).toHaveCount(0)
    await expect(button(panel, 'Калибровать')).toBeEnabled({ timeout: 45000 })
    const before = await inspectCamera(phone)
    check(before.requests.length === count && before.requests.every(request => request.audio === false) &&
      before.requests[0].video.facingMode?.ideal === 'user' && before.state === 'live' && before.workers === count, 'front-camera')
    await phone.evaluate(() => { window.audit.firstTrack = window.probe.stream.getVideoTracks()[0] })
    await mirror.check()
    await slider('Сглаживание').fill('12')
    await phone.waitForFunction(() => window.audit.configuration?.smoothing === 12 && window.audit.configuration.mirror)
    await button(panel, 'Калибровать').click()
    await expect(panel.locator('#hint')).toHaveText('Нейтральное положение сохранено')
    await phone.waitForFunction(value => window.audit.report?.calibrated && window.audit.report.allowed === value, allowed)
  }

  async function sameCamera(count = 1) {
    check(await phone.evaluate(n => window.audit.firstTrack.readyState === 'live' &&
      window.audit.firstTrack === window.probe.stream.getVideoTracks()[0] &&
      window.probe.requests.length === n && window.probe.workers === n, count), 'restart')
  }

  async function blank(target) {
    await expect(target.locator('#inserts')).toHaveAttribute('visibility', 'hidden')
    await expect.poll(async () => target.locator('#inserts canvas').evaluate(c => {
      const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      return px.every(x => x === 0)
    })).toBe(true)
  }

  async function neutral(target = hero) {
    await expect(target.locator('#mouth-opening')).toHaveAttribute('display', 'none')
    await expect(target.locator('#lid-left')).toHaveAttribute('visibility', 'hidden')
    await expect(target.locator('#lid-right')).toHaveAttribute('visibility', 'hidden')
    await expect(target.locator('#head')).toHaveAttribute('transform', /^translate\(0\.00 0\.00\) rotate\(0\.00 /)
    await blank(target)
  }

  async function numericOnly(initial = false) {
    await Promise.all(targets().map(blank))
    await expect(panel.locator('video, audio')).toHaveCount(0)
    const snapshot = async () => Promise.all([
      phone.evaluate(() => window.audit.fragments), panel.evaluate(() => window.audit.snapshots),
      obs?.evaluate(() => window.audit.snapshots + window.audit.deskImages) ?? 0,
    ])
    // The studio can clear its canvas before the phone receives the mode change.
    if (!initial) await expect(phone.locator('.camera-mode')).toContainText('«Мимика»')
    const before = await snapshot()
    const previous = await phone.evaluate(() => window.audit.poses)
    await phone.waitForFunction(n => window.audit.poses >= n + 10, previous)
    const after = await snapshot()
    check(after.every((value, i) => value === before[i]), 'fragments-in-avatar')
    if (initial) check(after.every(value => !value) && await phone.evaluate(() =>
      !window.probe.returnedImages && !window.audit.encodes), 'numeric-images')
    await Promise.all(targets().map(blank))
  }

  async function liveImages() {
    await expect(phone.locator('.camera-mode')).toContainText('Живое лицо')
    await Promise.all(targets().map(async target => {
      await expect(target.locator('#inserts')).toHaveAttribute('visibility', 'visible')
      await expect.poll(async () => {
        const { centers, opaque, feather } = await canvasPixels(target)
        return centers.every(alpha => alpha >= 250) && opaque > 1000 && feather > 100
      }).toBe(true)
    }))
    check(await phone.evaluate(async () => {
      const image = await createImageBitmap(new Blob([window.audit.last.slice(48)], { type: 'image/webp' }))
      const valid = image.width === 480 && image.height === 112
      image.close()
      return valid
    }), 'WebP-size')
  }

  // Check visible mask geometry in SVG coordinates independently of control messages.
  // Read the horizontal and vertical alpha runs through each expected center.
  async function geometry(changed) {
    await Promise.all(targets().map(async root => {
      await expect.poll(() => root.locator('#inserts canvas').evaluate((canvas, changed) => {
        const { width, height } = canvas
        const data = canvas.getContext('2d').getImageData(0, 0, width, height).data
        function mask(x, y, w, h, dx, dy, size) {
          const cx = x + (changed ? dx : 0)
          const cy = y + (changed ? dy : 0)
          function axis(horizontal, length) {
            const solid = offset => {
              const u = (cx - 278) * 2 + (horizontal ? offset : 0)
              const v = (cy - 330) * 2 + (horizontal ? 0 : offset)
              return data[(v * width + u) * 4 + 3] >= 128
            }
            let left = 0, right = 0
            while (solid(left)) left--
            while (solid(right)) right++
            const expected = length * .83 * (changed ? size : 1)
            return Math.abs(left + right) < 10 && Math.abs((right - left) / 2 - expected) < 6
          }
          return axis(true, w) && axis(false, h)
        }
        return mask(467,491,183,130, 20,-15,.7) && mask(684,486,183,130, 20,-15,.7) &&
          mask(583,580,186,128, -15,20,.8)
      }, changed)).toBe(true)
    }))
  }

  async function generationRace() {
    step('early-camera-and-layout')
    await button(panel, 'Мимика').click()
    await numericOnly()
    const previous = await phone.evaluate(() => window.audit.reportGeneration)
    for (const [receiver, kind] of [[panel, 'camera'], [obs, 'layout']]) {
      await receiver.evaluate(race => { window.audit.generationRace = race }, { kind, previous })
    }
    await button(panel, 'Живое лицо').click()
    // No setting changes until both receivers have recovered by themselves.
    await Promise.all([panel, obs].map(async receiver => {
      await receiver.waitForFunction(() => window.audit.generationRace.recovered, null, { timeout: 8000 })
      const generation = await receiver.evaluate(() => {
        const { dropped } = window.audit.generationRace
        delete window.audit.generationRace
        return dropped
      })
      check(generation === await phone.evaluate(() => window.audit.reportGeneration), 'wrong-generation')
    }))
    await expect(button(panel, 'Калибровать')).toBeEnabled()
    await geometry(true)
    await sameCamera()
  }

  async function hiddenStudio(images) {
    step(images ? 'background-bridge-tiles' : 'background-bridge-motion')
    await show(phone, 0)
    await expect(obs.locator('#head')).toHaveAttribute('transform', /rotate\(-?[0-3]\./)
    // Only the disposable panel document is hidden. The mock phone and OBS stay visible.
    await panel.evaluate(() => {
      Object.defineProperties(document, {
        hidden: { configurable: true, value: true },
        visibilityState: { configurable: true, value: 'hidden' },
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    try {
      await show(phone, 2, .19)
      const result = await obs.evaluate(async () => {
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
        // Ignore the old frame and any packets still in flight (300 ms lifetime).
        await wait(400)
        const { deskFrames, deskImages } = window.audit
        await wait(450)
        return {
          poses: window.audit.deskFrames - deskFrames,
          images: window.audit.deskImages - deskImages,
          visible: document.querySelector('#inserts').getAttribute('visibility') === 'visible',
          tilted: /rotate\(-?(?:[6-9]|1\d)\./.test(document.querySelector('#head').getAttribute('transform')),
        }
      })
      console.log('BACKGROUND', result)
      check(result.poses > 0 && result.tilted && result.visible === images &&
        (images ? result.images > 0 : result.images === 0), 'stalled-hidden-bridge')
    } finally {
      await panel.evaluate(() => {
        delete document.hidden
        delete document.visibilityState
        document.dispatchEvent(new Event('visibilitychange'))
      })
    }
    await sameCamera()
    if (images) await liveImages()
  }

  async function liveSettings() {
    await liveImages()
    await geometry(false)
    step('position-on-both')
    await slider('Размер глаз').fill('70')
    await slider('Смещение глаз по горизонтали').fill('20')
    await slider('Смещение глаз по вертикали').fill('-15')
    await button(panel, 'Рот').click()
    await slider('Размер рта').fill('80')
    await slider('Смещение рта по горизонтали').fill('-15')
    await slider('Смещение рта по вертикали').fill('20')
    await geometry(true)
    await screenshot(panel, 'layout')
    await screenshot(obs, 'layout-obs')
    if (!hosted && !fault) await generationRace()
    step('reset')
    await button(panel, 'Сбросить настройки').click()
    await expect(slider('Сглаживание')).toHaveValue('35')
    await expect(mirror).toBeChecked()
    await phone.waitForFunction(() => window.audit.configuration.smoothing === 35 && window.audit.configuration.mirror)
    await expect(panel.locator('#hint')).toHaveText('Смотрите прямо, расслабьте лицо')
    await geometry(false)
    if (bridge) await hiddenStudio(true)
    await sameCamera()
    step('hide-without-stopping')
    await button(panel, 'Мимика').click()
    await numericOnly()
    await show(phone, 2)
    for (const root of targets()) await expect(root.locator('#mouth-opening')).toHaveAttribute('display','inline')
    await sameCamera()
    step('resume-without-restart')
    await button(panel, 'Живое лицо').click()
    await liveImages()
    await sameCamera()
  }

  if (fault) {
    step('viewer')
    obs = await createPage(1080, 1080)
    await button(panel, 'Вывод в OBS').click()
    await visit(obs, await panel.getByLabel('Адрес для OBS').inputValue(), '/obs')
    await button(panel, 'Подтвердить OBS').click()
    await expect(panel.getByRole('dialog')).toContainText('Источник подключён')
    await button(panel, 'Закрыть').click()

    step(bridge ? 'obs-direct-failure' : 'qr-without-route')
    await connectPhone()
    if (bridge) {
      await obs.waitForFunction(()=>window.audit.hiddenCandidates > 0)
      await phone.waitForFunction(()=>window.audit.pongs > 0)
      check(outputSessions.size > 0 && !counts.directAnswers, 'direct-not-blocked')
    } else {
      await expect(phone.getByRole('alert')).toContainText('Нет прямой связи с OBS')
      await expect(button(phone, 'Повторить связь с ПК')).toBeVisible()
      check(await phone.evaluate(()=>window.audit.hiddenCandidates >= 2), 'not-blocked')
      check(previewSessions.size === 0 && outputSessions.size === 0, 'early-offers')
    }
    await expect(button(phone, 'Включить камеру')).toBeVisible()
    await expect(button(phone, 'Включить камеру')).toBeEnabled()
    await neutral()
    check(await phone.evaluate(()=>window.audit.poses === 0 &&
      !window.probe.requests.length && !window.probe.stream), 'early-camera-or-retry')
    await screenshot(phone,'no-route')
    step('enable-camera-once')
    await camera(1)
    if (!bridge) {
      await expect(phone.locator('.pill[role=status]')).toHaveText('Подключено')
      await expect(phone.locator('.error')).toHaveCount(0)
    }
    await expect(button(phone, 'Повторить связь с ПК')).toHaveCount(0)
    await expect(obs.locator('svg#cat[data-character="cat"]')).toBeVisible()
    await phone.waitForFunction(n=>window.audit.peers.filter(p=>p.connectionState==='connected').length===n &&
      Object.keys(window.audit.sessionPoses).length===n, bridge ? 1 : 2)
    if (bridge) {
      step('wait-for-direct-timeout')
      await obs.waitForFunction(()=>window.audit.hiddenCandidates >= 2, null, {timeout: 26000})
      await phone.waitForFunction(()=>window.audit.peers.every(p=>['closed','connected'].includes(p.connectionState)) &&
        window.audit.peers.filter(p=>p.connectionState==='closed').length>=2, null, {timeout: 20000})
      await obs.waitForFunction(()=>window.audit.deskFrames >= 4)
      await expect(panel.locator('.pairing')).toContainText('Через студию')
      await expect(phone.locator('.pill[role=status]')).toHaveText('В студии')
    }
    step('simultaneous-motion')
    for (const name of ['left', 'right']) {
      await show(phone, 4)
      if (name === 'right') await mirror.uncheck()
      await Promise.all([obs, hero].map(root =>
        expect(root.locator('#lid-' + name)).toHaveAttribute('visibility', 'visible')))
    }
    await show(phone, 2, .19)
    for (const root of [obs, hero]) {
      await expect(root.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
      await expect(root.locator('#head')).toHaveAttribute('transform', /rotate\(-?(?:[6-9]|1\d)\./)
    }
    await numericOnly(true)
    await screenshot(panel,'motion')
    await screenshot(obs,'output')
    await screenshot(phone,'restored')
    await Promise.all([panel, phone, obs].map(verifyPeer))
    const sessions = await phone.evaluate(()=>Object.keys(window.audit.sessionPoses))
    if (bridge) {
      check(sessions.length === 1 && previewSessions.has(sessions[0]) &&
        !outputSessions.has(sessions[0]) && !counts.directAnswers, 'bridge-isolation')
      const details = await obs.evaluate(()=>({
        deskFrames:window.audit.deskFrames,
        blockedAnswers:window.audit.hiddenCandidates,
        connected:window.audit.peers.filter(p=>p.connectionState==='connected').length,
        snapshots:window.audit.snapshots,
      }))
      console.log('BRIDGE', details)
      check(details.deskFrames > 0 && details.blockedAnswers > 0 &&
        details.connected === 1 && details.snapshots === 0, 'desk-bridge')
    } else {
      check(sessions.length === 2 && sessions.some(s=>previewSessions.has(s)) &&
        sessions.some(s=>outputSessions.has(s)), 'channel-isolation')
      check(['previewRetry','retry','previewSignal','signal'].every(type=>seen.has(type)), 'retries')
    }
    if (bridge) await hiddenStudio(false)
    step('live-with-viewer')
    await button(panel, 'Живое лицо').click()
    await liveSettings()
    if (bridge) {
      check(await obs.evaluate(() => window.audit.deskImages > 0 && !window.audit.snapshots), 'bridge-webp')
    }
    await Promise.all([panel, phone, obs].map(verifyPeer))
    step('stop')
    await button(phone,'Стоп').click()
    await expect(phone.locator('.pill[role=status]')).toHaveText('Нет подключения')
    await neutral()
    await neutral(obs)
    await screenshot(obs, 'neutral')
    const after = await inspectCamera(phone)
    check(after.state === 'ended' && after.requests.length === 1 && after.workers === 1 &&
      after.returnedImages > 0, 'stopped-camera')
    const stats = await phone.evaluate(()=>({poses:window.audit.poses,webp:window.audit.fragments,
      sessions:Object.values(window.audit.sessionPoses),hidden:window.audit.hiddenCandidates}))
    check(issues.size===0,'audit')
    console.log('CHECKED', {...counts,...stats,processed:after.processed})
    return
  }

  step('qr-preview')
  await connectPhone()
  step('wink-preview')
  await button(phone, 'Подмигнуть').click()
  await expect(hero.locator('#lid-left')).toHaveAttribute('visibility','visible')
  await expect(hero.locator('#lid-right')).toHaveAttribute('visibility','hidden')
  await neutral()
  check((await inspectCamera(phone)).requests.length === 0, 'wink-camera')
  step('numeric-consent')
  await screenshot(phone, 'consent')
  await camera(1, false)
  await show(phone, 4)
  await expect(hero.locator('#lid-left')).toHaveAttribute('visibility', 'visible')
  await mirror.uncheck()
  await expect(hero.locator('#lid-right')).toHaveAttribute('visibility', 'visible')
  step('roll-preview')
  await show(phone, 2, .19)
  await expect(hero.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await expect(hero.locator('#head')).toHaveAttribute('transform', /rotate\((?:[6-9]|1\d)\./)
  await screenshot(panel, 'motion')
  await screenshot(phone, 'camera')
  await numericOnly(true)
  await verifyPeer(panel)
  await verifyPeer(phone)
  check(!seen.has('viewer') && !seen.has('signal') && !seen.has('deskSignal'), 'early-obs')

  step('refuse-live-images')
  const generation = await phone.evaluate(() => window.audit.reportGeneration)
  await button(panel, 'Живое лицо').click()
  await expect(button(panel, 'Живое лицо')).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.locator('.pairing')).toContainText('Включить камеру')
  await phone.waitForFunction(old => window.audit.reportGeneration !== old && !window.audit.report.allowed, generation)
  await expect(phone.locator('.camera-mode')).toContainText('только мимики')
  await numericOnly(true)
  await sameCamera()
  await screenshot(panel, 'restricted')
  await button(phone, 'Выключить камеру').click()
  await neutral()
  await expect(button(phone, 'Включить камеру')).toBeEnabled()
  check((await inspectCamera(phone)).state === 'ended', 'preview-hidden-track')

  step('grant-live-on-same-qr')
  await camera(2)
  await liveImages()
  await screenshot(panel, 'preview-live')
  await sameCamera(2)
  await button(panel, 'Мимика').click()
  await numericOnly()
  await sameCamera(2)
  await button(phone, 'Выключить камеру').click()
  await neutral()

  async function reload(count) {
    const old = await phone.evaluate(() => window.audit.peers.length)
    await panel.reload()
    await expect(panel.locator('main')).toHaveAttribute('data-source','phone')
    await phone.waitForFunction(n => window.audit.peers.length > n &&
      window.audit.peers.at(-1).connectionState === 'connected', old)
    await expect(phone.locator('.pill[role=status]')).toHaveText('В студии')
    const result = await inspectCamera(phone)
    check(result.requests.length === count && result.workers === count, 'restarted-after-reload')
    return result.state
  }
  step('reload-preview')
  check(await reload(2) === 'ended', 'restart-when-hidden')
  await camera(3)
  await show(phone, 2, .19)
  await expect(hero.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await expect(hero.locator('#head')).toHaveAttribute('transform', /rotate\(-?(?:[6-9]|1\d)\./)
  await screenshot(panel, 'reloaded')
  step('reload-active-preview')
  await verifyPeer(panel)
  await numericOnly()
  await phone.evaluate(() => { window.audit.previousTrack = window.probe.stream.getVideoTracks()[0] })
  const preserved = await reload(3) === 'live'
  console.log('PREVIEW RELOAD', preserved ? 'same camera' : 'explicit restart')
  if (preserved) {
    check(await phone.evaluate(() => window.audit.previousTrack === window.probe.stream.getVideoTracks()[0]), 'changed-track')
  } else {
    check(await phone.evaluate(() => window.audit.previousTrack.readyState === 'ended'), 'hanging-track')
    await neutral()
    await camera(4)
  }
  await mirror.uncheck()
  await show(phone, 4)
  await expect(hero.locator('#lid-right')).toHaveAttribute('visibility', 'visible')
  await show(phone, 2, .19)
  await expect(hero.locator('#mouth-opening')).toHaveAttribute('display', 'inline')
  await expect(hero.locator('#head')).toHaveAttribute('transform', /rotate\(-?(?:[6-9]|1\d)\./)
  await numericOnly()
  step('stop-preview')
  await button(phone, 'Стоп').click()
  await expect(phone.locator('.pill[role=status]')).toHaveText('Нет подключения')
  await expect(button(panel, 'Подключить по QR')).toBeEnabled()
  await neutral()
  await verifyPeer(panel)
  await verifyPeer(phone)
  const first = await phone.evaluate(() => ({
    peers: window.audit.peers.length, poses: window.audit.poses, fragments: window.audit.fragments,
    sessions: Object.keys(window.audit.sessionPoses),
    images: [...window.audit.fragmentSessions], cameras: [...window.audit.cameraSessions], layouts: window.audit.layoutSessions.size,
  }))
  check(first.poses > 0 && first.fragments > 0 && first.sessions.length >= 3 && !first.layouts &&
    first.images.length > 0 && first.cameras.length > 0 &&
    [...first.sessions, ...first.images, ...first.cameras].every(s => previewSessions.has(s)), 'preview-channels')
  const stopped = await inspectCamera(phone)
  check(stopped.state === 'ended' && stopped.requests.length === (preserved ? 3 : 4) && stopped.returnedImages > 0, 'stopped-preview')
  check(!seen.has('viewer') && !seen.has('signal') && !seen.has('deskSignal') && seen.has('stop'), 'obs-free')
  console.log('PREVIEW', { ...counts, peers: first.peers, poses: first.poses, webp: first.fragments, processed: stopped.processed })
  seen.delete('stop')

  step('new-qr')
  await connectPhone()
  await camera(1)
  await show(phone, 2)
  await expect(hero.locator('#mouth-opening')).toHaveAttribute('display','inline')
  await numericOnly(true)
  step('viewer')
  obs = await createPage(1080, 1080)
  await button(panel, 'Вывод в OBS').click()
  await visit(obs, await panel.getByLabel('Адрес для OBS').inputValue(), '/obs')
  await button(panel, 'Подтвердить OBS').click()
  await expect(panel.getByRole('dialog')).toContainText('Источник подключён')
  await button(panel, 'Закрыть').click()
  await expect(phone.locator('.pill[role=status]')).toHaveText('Подключено')
  await expect(obs.locator('svg#cat[data-character="cat"]')).toBeVisible()
  await expect(obs.locator('button, a, input, video, audio, p, dialog, .qr, .phrase')).toHaveCount(0)
  check(await obs.evaluate(() => getComputedStyle(document.body).backgroundColor === 'rgba(0, 0, 0, 0)'), 'opaque')
  step('simultaneous-motion')
  await sameCamera()
  check(await phone.evaluate(() => window.audit.peers.filter(p => p.connectionState === 'connected').length === 2), 'connected')
  for (const name of ['left', 'right']) {
    await show(phone, 4)
    if (name === 'right') await mirror.uncheck()
    await Promise.all([obs, hero].map(root =>
      expect(root.locator('#lid-' + name)).toHaveAttribute('visibility', 'visible')))
  }
  await show(phone, 2, .19)
  await Promise.all([obs, hero].map(root =>
    expect(root.locator('#mouth-opening')).toHaveAttribute('display', 'inline')))
  await numericOnly(true)
  step('live-with-viewer')
  await button(panel, 'Живое лицо').click()
  await liveSettings()
  await screenshot(panel, 'studio')
  await screenshot(phone, 'live')
  await screenshot(obs, 'obs')
  step('panel-closed')
  await verifyPeer(panel)
  check(await panel.evaluate(() => window.audit.peers.filter(p => p.connectionState === 'connected').length === 2), 'panel-rtc')
  await panel.close()
  const n = await phone.evaluate(() => window.audit.fragments)
  await show(phone, 0)
  await phone.waitForFunction(count => window.audit.fragments > count + 10, n)
  await expect(obs.locator('#inserts')).toHaveAttribute('visibility','visible')
  await sameCamera()
  // Keep the receiver live beyond the Worker owner timeout, even if pagehide POST was lost.
  step('owner-timeout')
  const start = await phone.evaluate(() => [performance.now(), window.audit.poses, window.audit.fragments])
  await phone.waitForFunction(([time, poses]) => performance.now() - time >= 13000 &&
    window.audit.poses > poses + 12, start, { timeout: 29000, polling: 150 })
  await expect(phone.locator('.pill[role=status]')).toHaveText('Подключено')
  check(await phone.evaluate(n => window.audit.fragments > n + 4, start[2]), 'stopped-after-panel-closed')
  await expect(obs.locator('#inserts')).toHaveAttribute('visibility', 'visible')
  check((await canvasPixels(obs)).opaque > 1000, 'blank-after-panel-closed')
  await sameCamera()
  step('stop')
  await button(phone, 'Стоп').click()
  await expect(phone.locator('.pill[role=status]')).toHaveText('Нет подключения')
  await neutral(obs)
  await expect.poll(() => seen.has('stop'), { timeout: 8000 }).toBe(true)
  const after = await inspectCamera(phone)
  check(after.state === 'ended' && after.requests.length === 1 && after.workers === 1, 'stopped-camera')
  await verifyPeer(phone)
  await verifyPeer(obs)
  const sessions = await phone.evaluate(() => ({
    poses: Object.keys(window.audit.sessionPoses),
    fragments: [...window.audit.fragmentSessions],
    cameras: [...window.audit.cameraSessions], layouts: [...window.audit.layoutSessions],
    commands: [...window.audit.commandSessions],
    peers: window.audit.peers.length,
  }))
  check(sessions.peers === 2 && sessions.poses.length === 2 &&
    sessions.poses.some(s => previewSessions.has(s)) && sessions.poses.some(s => outputSessions.has(s)) &&
    sessions.fragments.length === 2 && sessions.fragments.every(s => sessions.poses.includes(s)) &&
    sessions.cameras.length === 1 && previewSessions.has(sessions.cameras[0]) &&
    sessions.layouts.length === 1 && outputSessions.has(sessions.layouts[0]) &&
    sessions.commands.length === 1 && sessions.commands[0] === sessions.cameras[0] &&
    sessions.cameras[0] !== sessions.layouts[0], 'channel-isolation')
  console.log('COMMANDS', [...seen].join(','))
  check(['create','invite','join','decide','viewer','signal','phoneMode','status','lease','stop',
    'previewEnable','previewSignal','deskSignal','owner'].every(type => seen.has(type)),
    'missing-command')
  const stats = await phone.evaluate(() => ({ poses: window.audit.poses, webp: window.audit.fragments }))
  check(issues.size === 0, 'audit')
  console.log('CHECKED', { ...counts, ...stats, processed: after.processed,
    losses: await phone.evaluate(() => window.audit.losses), afterConsentLosses: await phone.evaluate(() => window.audit.afterConsentLosses) })
}

async function cleanup() {
  if (!ownerContext || !seen.has('create')) return
  for (const page of ownerContext.pages()) await page.close()
  const restored = await ownerContext.newPage()
  await restored.goto('/')
  // Only delete the scene minted in this ephemeral profile during this run.
  const [scene, hasKey] = await restored.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('mur.web.owner'))
    return [saved?.scene, !!saved?.viewerKey]
  })
  check(!!scene && (!createdScene || scene === createdScene), 'cleanup-owner')
  await button(restored, 'Вывод в OBS').click()
  // The dialog resets pending confirmations when the async local URL check settles.
  if (hasKey) await expect(restored.getByLabel('Адрес для OBS')).toBeVisible()
  await button(restored, 'Удалить сцену').click()
  await button(restored, 'Удалить навсегда').click()
  await restored.waitForFunction(() => localStorage.getItem('mur.web.owner') === null)
  check(seen.has('delete'), 'cleanup-request')
  console.log('CLEANED')
}

try {
  await verify()
} catch (error) {
  // Playwright's raw errors can contain private links, pairing codes and authorization keys.
  const lines = [...String(error?.stack).matchAll(/phone\.mjs:(\d+):\d+/g)].map(m => m[1])
  console.log('FAIL', stage, error?.name === 'TimeoutError' ? 'timeout' : 'check', [...issues], lines)
  for (const context of browser?.contexts() ?? []) {
    for (const page of context.pages()) {
      const state = await page.evaluate(() => ({
        peers: window.audit?.peers.map(pc => pc.connectionState),
        forbidden: window.audit?.forbidden, fragments: window.audit?.fragments, poses: window.audit?.poses,
        captures: window.probe?.requests.length, track: window.probe?.stream?.getVideoTracks()[0]?.readyState,
        panel: !!document.querySelector('.studio'), phone: !!document.querySelector('.phone'),
        consent: window.audit?.consent, losses: window.audit?.losses, afterConsentLosses: window.audit?.afterConsentLosses,
        afterConsentPoses: window.audit?.afterConsentPoses, generationPoses: window.audit?.generationPoses,
        encodes: window.audit?.encodes, images: window.probe?.returnedImages,
        allowed: window.audit?.report?.allowed, calibrated: window.audit?.report?.calibrated, connected: !!document.querySelector('.pill.online'),
        blocked: document.body?.textContent?.includes('Канал занят.'),
        errors: document.querySelectorAll('[role=alert]').length,
      })).catch(() => null)
      if (state) console.log('STATE', state)
    }
  }
  process.exitCode = 1
} finally {
  await cleanup().catch(error => {
    const lines = [...String(error?.stack).matchAll(/phone\.mjs:(\d+):\d+/g)].map(m => m[1])
    console.log('FAIL cleanup', [...issues], lines)
    process.exitCode = 1
  })
  await browser?.close().catch(() => { process.exitCode = 1 })
}
if (issues.size) process.exitCode = 1
if (!process.exitCode) console.log('PASS sites-preview-phone')
