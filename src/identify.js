import { ascii } from './bin.js'

const PNG = [137, 80, 78, 71, 13, 10, 26, 10]

function startsWith(bytes, sig) {
  if (bytes.length < sig.length) return false
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false
  return true
}

function hasPdf(bytes) {
  const limit = Math.min(bytes.length, 1024)
  const head = ascii(bytes, 0, limit)
  return head.includes('%PDF-')
}

function looksLikeMarkup(bytes) {
  let i = 0
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++
  if (bytes[i] !== 0x3c) return ''
  const sample = ascii(bytes, i, Math.min(2048, bytes.length - i)).toLowerCase()
  if (sample.startsWith('<svg') || sample.includes('<svg')) return 'svg'
  if (sample.startsWith('<!doctype html') || sample.startsWith('<html') || sample.startsWith('<script') || sample.startsWith('<head')) return 'html'
  return ''
}

function officeHint(bytes) {
  const sample = ascii(bytes, 0, Math.min(bytes.length, 65536))
  return sample.includes('[Content_Types].xml') || sample.includes('word/') || sample.includes('xl/') || sample.includes('ppt/')
}

export function identify(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { kind: 'jpeg', label: 'JPEG' }
  if (startsWith(data, PNG)) return { kind: 'png', label: 'PNG' }
  if (ascii(data, 0, 6) === 'GIF87a' || ascii(data, 0, 6) === 'GIF89a') return { kind: 'gif', label: 'GIF' }
  if (ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 4) === 'WEBP') return { kind: 'webp', label: 'WebP' }
  if (ascii(data, 0, 4) === 'RIFF') return { kind: 'media', label: 'RIFF media' }
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) return { kind: 'bmp', label: 'BMP' }
  if (hasPdf(data)) return { kind: 'pdf', label: 'PDF' }
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && (data[2] === 0x03 || data[2] === 0x05 || data[2] === 0x07)) {
    return officeHint(data)
      ? { kind: 'office', label: 'Office document' }
      : { kind: 'zip', label: 'ZIP archive' }
  }
  if (data.length >= 4 && data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0) return { kind: 'ole', label: 'OLE compound file' }
  if (data.length >= 2 && data[0] === 0x4d && data[1] === 0x5a) return { kind: 'exe', label: 'Windows program' }
  if (ascii(data, 0, 4) === '\u007fELF') return { kind: 'elf', label: 'executable' }
  if (data.length >= 4) {
    const mag = (data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]
    if (mag === 0xfeedface || mag === 0xfeedfacf || mag === 0xcafebabe || mag === 0xcefaedfe || mag === 0xcffaedfe) {
      return { kind: 'macho', label: 'program' }
    }
  }
  if (ascii(data, 4, 4) === 'ftyp') return { kind: 'media', label: 'media container' }
  const markup = looksLikeMarkup(data)
  if (markup === 'svg') return { kind: 'svg', label: 'SVG' }
  if (markup === 'html') return { kind: 'html', label: 'HTML' }
  return { kind: 'unknown', label: 'unrecognized file' }
}

export const REFUSALS = {
  office: 'This is a Word, Excel, or PowerPoint file. It can carry macros and embedded programs. This app does not rebuild it, so there is no download.',
  zip: 'This is a zip archive. It can carry other programs. This app does not rebuild archives, so there is no download.',
  ole: 'This is an old Office or compound document. It can carry macros. This app does not rebuild it, so there is no download.',
  exe: 'This is a Windows program. There is no cleaned copy of a program.',
  elf: 'This is a program. There is no cleaned copy of a program.',
  macho: 'This is a program. There is no cleaned copy of a program.',
  svg: 'This is SVG. It can contain scripts. This app does not rebuild markup, so there is no download.',
  html: 'This is HTML. It can contain scripts. This app does not rebuild markup, so there is no download.',
  media: 'This is audio or video. This app does not rebuild media containers, so there is no download.',
  unknown: 'This file is not a type this app can rebuild. There is no download.',
}
