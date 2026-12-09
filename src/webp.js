import { ascii, concat, putU32le, u32le } from './bin.js'

const KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF'])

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
  return {
    chunks,
    dropped: chunks.filter((chunk) => !KEEP.has(chunk.tag)).map((chunk) => chunk.tag.trim()),
    animated: chunks.some((chunk) => chunk.tag === 'ANIM' || chunk.tag === 'ANMF'),
    trailing: bytes.length - i,
  }
}

export function sanitizeWebp(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const report = inspectWebp(bytes)
  const kept = []
  let i = 12
  while (i + 8 <= bytes.length) {
    const tag = ascii(bytes, i, 4)
    const size = u32le(bytes, i + 4)
    const dataEnd = i + 8 + size
    if (KEEP.has(tag)) kept.push(bytes.subarray(i, dataEnd))
    i = dataEnd + (size % 2)
  }
  if (!kept.length) {
    const error = new Error('This WebP has no picture data. There is no download.')
    error.code = 'parse'
    throw error
  }
  const body = concat(kept)
  const out = concat([
    new Uint8Array([0x52, 0x49, 0x46, 0x46]),
    putU32le(body.length + 4),
    new Uint8Array([0x57, 0x45, 0x42, 0x50]),
    body,
  ])
  return { bytes: out, report }
}
