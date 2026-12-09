import { ascii, concat, putU32le, u32le } from './bin.js'
import { assertPictureSize, raiseDelays } from './limits.js'

const KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF'])

function read24(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)
}

function put24(value) {
  return Uint8Array.from([value & 255, (value >> 8) & 255, (value >> 16) & 255])
}

export function inspectWebp(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') {
    const error = new Error('This is not a WebP. There is no download.')
    error.code = 'parse'
    throw error
  }
  const chunks = []
  let i = 12
  while (i + 8 <= bytes.length) {
    const tag = ascii(bytes, i, 4)
    const size = u32le(bytes, i + 4)
    const dataEnd = i + 8 + size
    if (dataEnd > bytes.length) {
      const error = new Error('This WebP is truncated. There is no download.')
      error.code = 'parse'
      throw error
    }
    chunks.push({ tag, size })
    i = dataEnd + (size % 2)
  }
  let width = 0
  let height = 0
  const delays = []
  let cursor = 12
  while (cursor + 8 <= bytes.length) {
    const tag = ascii(bytes, cursor, 4)
    const size = u32le(bytes, cursor + 4)
    const data = cursor + 8
    if (tag === 'VP8X' && size >= 10) {
      width = 1 + read24(bytes, data + 4)
      height = 1 + read24(bytes, data + 7)
    } else if (tag === 'ANMF' && size >= 16) {
      width = Math.max(width, 1 + read24(bytes, data + 6))
      height = Math.max(height, 1 + read24(bytes, data + 9))
      delays.push(read24(bytes, data + 12))
    }
    cursor = data + size + (size % 2)
  }
  return {
    chunks,
    dropped: chunks.filter((chunk) => !KEEP.has(chunk.tag)).map((chunk) => chunk.tag.trim()),
    animated: chunks.some((chunk) => chunk.tag === 'ANIM' || chunk.tag === 'ANMF'),
    trailing: bytes.length - i,
    width,
    height,
    delays,
  }
}

function blobBytes(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('This WebP could not be re-encoded. There is no download.'))
        return
      }
      resolve(new Uint8Array(await blob.arrayBuffer()))
    }, type, quality)
  })
}

function drawFrame(image, fill) {
  const canvas = document.createElement('canvas')
  canvas.width = image.displayWidth || image.width
  canvas.height = image.displayHeight || image.height
  const context = canvas.getContext('2d')
  if (fill) {
    context.fillStyle = fill
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context.drawImage(image, 0, 0)
  return canvas
}

async function decodeFrames(bytes) {
  if (typeof ImageDecoder !== 'function') {
    const error = new Error('This WebP could not be re-encoded. There is no download.')
    error.code = 'decode'
    throw error
  }
  const decoder = new ImageDecoder({ data: bytes.slice(), type: 'image/webp' })
  try {
    await decoder.tracks.ready
    const track = decoder.tracks.selectedTrack
    const frames = []
    for (let index = 0; index < track.frameCount; index++) {
      const result = await decoder.decode({ frameIndex: index })
      const image = result.image
      assertPictureSize(image.displayWidth, image.displayHeight)
      const delayMs = Math.round((image.duration || 0) / 1000)
      const still = await blobBytes(drawFrame(image), 'image/webp', 0.85)
      frames.push({ still, delayMs, width: image.displayWidth, height: image.displayHeight, image })
    }
    return frames
  } finally {
    decoder.close?.()
  }
}

function payloadOf(still) {
  const parts = []
  let i = 12
  while (i + 8 <= still.length) {
    const tag = ascii(still, i, 4)
    const size = u32le(still, i + 4)
    const end = i + 8 + size
    if (end > still.length) break
    if (tag === 'VP8 ' || tag === 'VP8L' || tag === 'ALPH') parts.push(still.subarray(i, end + (size % 2)))
    i = end + (size % 2)
  }
  if (!parts.length) {
    const error = new Error('This WebP could not be re-encoded. There is no download.')
    error.code = 'decode'
    throw error
  }
  return concat(parts)
}

function muxFrames(frames) {
  if (frames.length === 1) return frames[0].still
  const width = Math.max(...frames.map((frame) => frame.width))
  const height = Math.max(...frames.map((frame) => frame.height))
  const vp8x = concat([
    new TextEncoder().encode('VP8X'),
    putU32le(10),
    Uint8Array.from([0x12, 0, 0, 0]),
    put24(width - 1),
    put24(height - 1),
  ])
  const anim = concat([
    new TextEncoder().encode('ANIM'),
    putU32le(6),
    new Uint8Array(6),
  ])
  const anmfs = frames.map((frame) => {
    const payload = payloadOf(frame.still)
    const header = concat([
      put24(0),
      put24(0),
      put24(Math.max(0, frame.width - 1)),
      put24(Math.max(0, frame.height - 1)),
      put24(frame.delayMs),
      new Uint8Array([0]),
    ])
    const size = header.length + payload.length
    return concat([new TextEncoder().encode('ANMF'), putU32le(size), header, payload])
  })
  const body = concat([new TextEncoder().encode('WEBP'), vp8x, anim, ...anmfs])
  return concat([
    new TextEncoder().encode('RIFF'),
    putU32le(body.length),
    body,
  ])
}

export async function sanitizeWebp(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const report = inspectWebp(bytes)
  if (report.width && report.height) assertPictureSize(report.width, report.height)
  const decoded = await decodeFrames(bytes)
  for (const frame of decoded) frame.image.close?.()
  const timed = raiseDelays(decoded.map((frame) => ({ delayMs: frame.delayMs, still: frame.still, width: frame.width, height: frame.height })))
  const out = muxFrames(timed.frames)
  const first = decoded[0]
  const white = URL.createObjectURL(new Blob([await blobBytes(drawFrame(await createImageBitmap(new Blob([first.still])), '#ffffff'), 'image/png')]))
  const black = URL.createObjectURL(new Blob([await blobBytes(drawFrame(await createImageBitmap(new Blob([first.still])), '#000000'), 'image/png')]))
  return {
    bytes: out,
    report: { ...report, fastFrames: timed.fastFrames },
    previewUrls: [white, black],
    grounds: ['On white', 'On black'],
  }
}
