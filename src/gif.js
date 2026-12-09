import { ascii } from './bin.js'
import { decodeGif, encodeGif } from './gif-pixels.js'
import { assertPictureSize, raiseDelays } from './limits.js'

function readSubBlocks(bytes, offset) {
  let i = offset
  const start = offset
  while (i < bytes.length) {
    const size = bytes[i]
    i += 1
    if (size === 0) return { next: i, bytes: bytes.subarray(start, i) }
    if (i + size > bytes.length) {
      const error = new Error('This GIF is truncated. There is no download.')
      error.code = 'parse'
      throw error
    }
    i += size
  }
  const error = new Error('This GIF is truncated. There is no download.')
  error.code = 'parse'
  throw error
}

function subBlockText(bytes, offset) {
  let i = offset
  let text = ''
  while (i < bytes.length) {
    const size = bytes[i]
    i += 1
    if (size === 0) break
    if (i + size > bytes.length) break
    text += ascii(bytes, i, size)
    i += size
  }
  const clean = text.replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length >= 1 ? clean : ''
}

function isNetscapeLoop(block) {
  if (block.length !== 19) return false
  if (block[0] !== 0x21 || block[1] !== 0xff || block[2] !== 0x0b) return false
  const sig = 'NETSCAPE2.0'
  for (let i = 0; i < sig.length; i++) if (block[3 + i] !== sig.charCodeAt(i)) return false
  return block[14] === 0x03 && block[15] === 0x01 && block[18] === 0x00
}

export function inspectGif(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const sig = ascii(bytes, 0, 6)
  if (sig !== 'GIF87a' && sig !== 'GIF89a') {
    const error = new Error('This is not a GIF. There is no download.')
    error.code = 'parse'
    throw error
  }
  if (bytes.length < 13) {
    const error = new Error('This GIF is truncated. There is no download.')
    error.code = 'parse'
    throw error
  }
  const packed = bytes[10]
  const gct = (packed & 0x80) ? 3 * (1 << ((packed & 7) + 1)) : 0
  let i = 13 + gct
  let frames = 0
  let comments = 0
  const commentTexts = []
  let apps = 0
  let netscape = 0
  let plain = 0
  let trailer = -1
  while (i < bytes.length) {
    const marker = bytes[i]
    if (marker === 0x3b) {
      trailer = i
      break
    }
    if (marker === 0x2c) {
      if (i + 10 > bytes.length) break
      const local = bytes[i + 9]
      let next = i + 10
      if (local & 0x80) next += 3 * (1 << ((local & 7) + 1))
      next += 1
      const sub = readSubBlocks(bytes, next)
      frames += 1
      i = sub.next
      continue
    }
    if (marker === 0x21) {
      const label = bytes[i + 1]
      const sub = readSubBlocks(bytes, i + 2)
      const block = bytes.subarray(i, sub.next)
      if (label === 0xfe) {
        comments += 1
        const text = subBlockText(bytes, i + 2)
        if (text) commentTexts.push(text)
      }
      else if (label === 0x01) plain += 1
      else if (label === 0xff) {
        if (isNetscapeLoop(block)) netscape += 1
        else apps += 1
      }
      i = sub.next
      continue
    }
    const error = new Error('This GIF could not be read. There is no download.')
    error.code = 'parse'
    throw error
  }
  return {
    frames,
    comments,
    commentTexts,
    apps,
    netscape,
    plain,
    trailing: trailer >= 0 ? bytes.length - (trailer + 1) : bytes.length - i,
    trailerFound: trailer >= 0,
  }
}

export async function sanitizeGif(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const report = inspectGif(bytes)
  const width = bytes[6] | (bytes[7] << 8)
  const height = bytes[8] | (bytes[9] << 8)
  assertPictureSize(width, height)
  if (report.frames * width * height > 16_000_000) {
    const error = new Error('This picture is too large. There is no download.')
    error.code = 'size'
    throw error
  }
  const decoded = decodeGif(bytes)
  const timed = raiseDelays(decoded.frames)
  const out = encodeGif(decoded.width, decoded.height, timed.frames)
  return { bytes: out, report: { ...report, fastFrames: timed.fastFrames, frames: timed.frames.length } }
}
