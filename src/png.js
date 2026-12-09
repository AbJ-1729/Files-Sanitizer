import { ascii, u32be } from './bin.js'

const SIG = [137, 80, 78, 71, 13, 10, 26, 10]

export function inspectPng(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  for (let i = 0; i < SIG.length; i++) {
    if (bytes[i] !== SIG[i]) {
      const error = new Error('This is not a PNG. There is no download.')
      error.code = 'parse'
      throw error
    }
  }
  const chunks = []
  const texts = []
  let compressedText = 0
  let i = 8
  let end = -1
  while (i + 12 <= bytes.length) {
    const length = u32be(bytes, i)
    const type = ascii(bytes, i + 4, 4)
    const next = i + 12 + length
    if (next > bytes.length) break
    chunks.push({ type, length })
    if (type === 'tEXt' && length > 0 && length < 400) {
      const data = bytes.subarray(i + 8, i + 8 + length)
      const nul = data.indexOf(0)
      if (nul > 0) {
        const value = ascii(data, nul + 1, data.length - nul - 1).replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim()
        if (value) texts.push(value)
      }
    } else if (type === 'zTXt' || type === 'iTXt') {
      compressedText += 1
    }
    i = next
    if (type === 'IEND') {
      end = i
      break
    }
  }
  return {
    chunks,
    texts,
    compressedText,
    animated: chunks.some((chunk) => chunk.type === 'acTL'),
    textChunks: chunks.filter((chunk) => chunk.type === 'tEXt' || chunk.type === 'zTXt' || chunk.type === 'iTXt').length,
    exif: chunks.some((chunk) => chunk.type === 'eXIf'),
    iccp: chunks.some((chunk) => chunk.type === 'iCCP'),
    time: chunks.some((chunk) => chunk.type === 'tIME'),
    trailing: end >= 0 ? bytes.length - end : 0,
    ended: end >= 0,
  }
}
