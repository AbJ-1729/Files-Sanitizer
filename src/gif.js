import { ascii } from './bin.js'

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

export function sanitizeGif(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const report = inspectGif(bytes)
  const packed = bytes[10]
  const gct = (packed & 0x80) ? 3 * (1 << ((packed & 7) + 1)) : 0
  const headEnd = 13 + gct
  const parts = [bytes.subarray(0, headEnd)]
  let i = headEnd
  while (i < bytes.length) {
    const marker = bytes[i]
    if (marker === 0x3b) {
      parts.push(bytes.subarray(i, i + 1))
      break
    }
    if (marker === 0x2c) {
      const start = i
      const local = bytes[i + 9]
      let next = i + 10
      if (local & 0x80) next += 3 * (1 << ((local & 7) + 1))
      next += 1
      const sub = readSubBlocks(bytes, next)
      parts.push(bytes.subarray(start, sub.next))
      i = sub.next
      continue
    }
    if (marker === 0x21) {
      const label = bytes[i + 1]
      const sub = readSubBlocks(bytes, i + 2)
      const block = bytes.subarray(i, sub.next)
      const keep = label === 0xf9 || (label === 0xff && isNetscapeLoop(block))
      if (keep) parts.push(block)
      i = sub.next
      continue
    }
    const error = new Error('This GIF could not be rebuilt. There is no download.')
    error.code = 'parse'
    throw error
  }
  if (!report.trailerFound) {
    const error = new Error('This GIF has no end marker. There is no download.')
    error.code = 'parse'
    throw error
  }
  let size = 0
  for (const part of parts) size += part.length
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return { bytes: out, report }
}
