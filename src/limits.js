import { Inflate } from 'pako'

export const MAX_DIMENSION = 8192
export const MAX_PIXELS = 16_000_000
export const MAX_STREAM = 32 * 1024 * 1024
export const MIN_FRAME_MS = 100

export function tooLarge(kind) {
  const error = new Error(
    kind === 'stream'
      ? 'This PDF stream is too large. There is no download.'
      : 'This picture is too large. There is no download.',
  )
  error.code = 'size'
  return error
}

export function assertPictureSize(width, height) {
  if (!width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
    throw tooLarge('picture')
  }
}

export function cappedInflate(data, gzip = false) {
  if (data.length > MAX_STREAM) throw tooLarge('stream')
  const chunks = []
  let total = 0
  const inflator = new Inflate(gzip ? { windowBits: 31 } : undefined)
  inflator.onData = (chunk) => {
    total += chunk.length
    if (total > MAX_STREAM) throw tooLarge('stream')
    chunks.push(chunk)
  }
  inflator.push(data, true)
  if (inflator.err) {
    const error = new Error('A compressed section could not be read. There is no download, and the file was not uploaded.')
    error.code = 'unreadable'
    throw error
  }
  let size = 0
  for (const chunk of chunks) size += chunk.length
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

export function raiseDelays(frames) {
  const fastFrames = []
  const next = frames.map((frame, index) => {
    const delay = Number(frame.delayMs) || 0
    if (delay >= MIN_FRAME_MS) return frame
    fastFrames.push({ index: index + 1, delay })
    return { ...frame, delayMs: MIN_FRAME_MS }
  })
  return { frames: next, fastFrames }
}
