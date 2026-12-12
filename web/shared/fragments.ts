import { idPattern } from './protocol'

export const tileWidth = 160
export const tileHeight = 112
export const maxPacket = 48 * 1024

export type Stamp = {
  session: string
  generation: number
  seq: number
  capturedAt: number
}

// F1 | session (22 ASCII) | generation, seq, capturedAt (3 × Float64 LE) | WebP
const headerSize = 48
const width = tileWidth * 3

function validStamp(stamp: Stamp): boolean {
  return typeof stamp?.session === 'string' && idPattern.test(stamp.session) &&
    Number.isSafeInteger(stamp.generation) && stamp.generation > 0 &&
    Number.isSafeInteger(stamp.seq) && stamp.seq > 0 &&
    Number.isFinite(stamp.capturedAt) && Math.abs(stamp.capturedAt) <= Number.MAX_SAFE_INTEGER
}

function fourCC(view: DataView, at: number): string {
  return String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))
}

function uint24(view: DataView, at: number): number {
  return view.getUint16(at, true) + (view.getUint8(at + 2) << 16)
}

// Inspect the container and coded dimensions before passing compressed pixels to the decoder.
export function validWebP(data: Uint8Array): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (view.byteLength < 20 || fourCC(view, 0) !== 'RIFF' || view.getUint32(4, true) !== view.byteLength - 8 ||
      fourCC(view, 8) !== 'WEBP') {
    return false
  }

  let cursor = 12
  function readChunk(name: string): DataView | null {
    if (cursor + 8 > view.byteLength || fourCC(view, cursor) !== name) {
      return null
    }

    const size = view.getUint32(cursor + 4, true)
    const start = cursor + 8
    cursor = start + size + size % 2
    if (cursor > view.byteLength || (size % 2 && view.getUint8(cursor - 1) !== 0)) {
      return null
    }

    return new DataView(view.buffer, view.byteOffset + start, size)
  }

  if (fourCC(view, cursor) === 'VP8L') {
    const lossless = readChunk('VP8L')
    if (!lossless || cursor !== view.byteLength || lossless.byteLength <= 5 || lossless.getUint8(0) !== 0x2f) {
      return false
    }

    // Two 14-bit dimensions minus one, alpha present, version zero.
    return lossless.getUint32(1, true) === ((width - 1) | ((tileHeight - 1) << 14) | (1 << 28))
  }

  const canvas = readChunk('VP8X')
  if (canvas?.byteLength !== 10 || canvas.getUint32(0, true) !== 0x10 ||
      uint24(canvas, 4) !== width - 1 || uint24(canvas, 7) !== tileHeight - 1) {
    return false
  }

  // An uncompressed alpha plane alone would exceed maxPacket.
  const alpha = readChunk('ALPH')
  if (!alpha || alpha.byteLength < 2 || (alpha.getUint8(0) & 0xe3) !== 1) {
    return false
  }

  const frame = readChunk('VP8 ')
  if (!frame || cursor !== view.byteLength || frame.byteLength <= 10) {
    return false
  }

  const tag = uint24(frame, 0)
  const partition = tag >>> 5
  return (tag & 0x19) === 0x10 && partition > 0 && partition < frame.byteLength - 10 &&
    uint24(frame, 3) === 0x2a019d && frame.getUint16(6, true) === width && frame.getUint16(8, true) === tileHeight
}

// Chromium добавляет ICC-профиль даже к стандартному холсту sRGB.
// Убираем его до упаковки. Приёмник по-прежнему не принимает метаданные.
function withoutProfile(buffer: ArrayBuffer) {
  const view = new DataView(buffer)
  if (buffer.byteLength < 38 || fourCC(view, 12) !== 'VP8X' || view.getUint32(16, true) !== 10 ||
      view.getUint8(20) !== 0x30 || fourCC(view, 30) !== 'ICCP' ||
      view.getUint32(4, true) !== buffer.byteLength - 8) {
    return buffer
  }

  const size = view.getUint32(34, true)
  const start = 38 + size + size % 2
  if (start >= buffer.byteLength) {
    return buffer
  }

  const data = new Uint8Array(buffer.byteLength - start + 30)
  data.set(new Uint8Array(buffer, 0, 30))
  data.set(new Uint8Array(buffer, start), 30)
  data[20] = 0x10
  new DataView(data.buffer).setUint32(4, data.byteLength - 8, true)
  return data.buffer
}

export function packFragments(stamp: Stamp, raw: ArrayBuffer): ArrayBuffer | null {
  if (!(raw instanceof ArrayBuffer) || !raw.byteLength || raw.byteLength > maxPacket + 4096) {
    return null
  }
  const data = withoutProfile(raw)
  if (!validStamp(stamp) ||
      headerSize + data.byteLength > maxPacket || !validWebP(new Uint8Array(data))) {
    return null
  }

  const packet = new ArrayBuffer(headerSize + data.byteLength)
  const view = new DataView(packet)
  view.setUint16(0, 0x4631)
  for (let i = 0; i < stamp.session.length; i++) {
    view.setUint8(i + 2, stamp.session.charCodeAt(i))
  }

  view.setFloat64(24, stamp.generation, true)
  view.setFloat64(32, stamp.seq, true)
  view.setFloat64(40, stamp.capturedAt, true)
  new Uint8Array(packet, headerSize).set(new Uint8Array(data))
  return packet
}

export function unpackFragments(packet: ArrayBuffer): {
  stamp: Stamp
  data: Uint8Array<ArrayBuffer>
} | null {
  if (!(packet instanceof ArrayBuffer) || packet.byteLength <= headerSize || packet.byteLength > maxPacket) {
    return null
  }

  const view = new DataView(packet)
  if (view.getUint16(0) !== 0x4631) {
    return null
  }

  const stamp = {
    session: String.fromCharCode(...new Uint8Array(packet, 2, 22)),
    generation: view.getFloat64(24, true),
    seq: view.getFloat64(32, true),
    capturedAt: view.getFloat64(40, true),
  }
  const data = new Uint8Array(packet, headerSize)
  return validStamp(stamp) && validWebP(data) ? { stamp, data } : null
}
