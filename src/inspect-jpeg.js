import { RejectedFile } from './inspect-pdf.js'

const SOF = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

function u16(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1]
}

function startsWith(bytes, offset, ascii) {
  if (offset + ascii.length > bytes.length) return false
  for (let i = 0; i < ascii.length; i++) {
    if (bytes[offset + i] !== ascii.charCodeAt(i)) return false
  }
  return true
}

function hashBytes(bytes) {
  let hash = 2166136261
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]
    hash = Math.imul(hash, 16777619)
  }
  hash ^= bytes.length
  return hash >>> 0
}

function printable(text, limit = 80) {
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

function decodeRaw(bytes, limit = 65535) {
  const slice = bytes.subarray(0, Math.min(bytes.length, limit))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(slice)
  } catch {
    let text = ''
    for (const byte of slice) text += String.fromCharCode(byte)
    return text
  }
}

function tiffU16(view, le, offset) {
  return le ? view.getUint16(offset, true) : view.getUint16(offset, false)
}

function tiffU32(view, le, offset) {
  return le ? view.getUint32(offset, true) : view.getUint32(offset, false)
}

function typeSize(type) {
  if (type === 1 || type === 2 || type === 6 || type === 7) return 1
  if (type === 3 || type === 8) return 2
  if (type === 4 || type === 9 || type === 11) return 4
  if (type === 5 || type === 10 || type === 12) return 8
  return 0
}

function readIfd(view, le, offset, depth, seen) {
  if (depth > 2 || offset < 0 || offset + 2 > view.byteLength || seen.has(offset)) return []
  seen.add(offset)
  const count = tiffU16(view, le, offset)
  if (count > 80) return []
  const entries = []
  let pos = offset + 2
  for (let n = 0; n < count; n++) {
    if (pos + 12 > view.byteLength) break
    const tag = tiffU16(view, le, pos)
    const type = tiffU16(view, le, pos + 2)
    const nvals = tiffU32(view, le, pos + 4)
    const size = typeSize(type)
    const total = size * nvals
    let valueOffset = pos + 8
    if (total > 4) {
      valueOffset = tiffU32(view, le, pos + 8)
      if (valueOffset < 0 || valueOffset + Math.min(total, 256) > view.byteLength) {
        pos += 12
        continue
      }
    }
    entries.push({ tag, type, nvals, valueOffset, total })
    pos += 12
  }
  return entries
}

function asciiAt(view, offset, count) {
  const n = Math.min(count, 120)
  let s = ''
  for (let i = 0; i < n && offset + i < view.byteLength; i++) {
    const b = view.getUint8(offset + i)
    if (b === 0) break
    s += String.fromCharCode(b)
  }
  return printable(s)
}

function rationals(view, le, offset, count) {
  const out = []
  for (let i = 0; i < count && i < 6; i++) {
    const at = offset + i * 8
    if (at + 8 > view.byteLength) break
    const num = tiffU32(view, le, at)
    const den = tiffU32(view, le, at + 4)
    out.push(den ? num / den : null)
  }
  return out
}

function formatGps(ref, parts) {
  if (!parts || parts.some((n) => n == null || !Number.isFinite(n))) return ''
  const [d, m, s] = parts
  const deg = Math.floor(d)
  const min = Math.floor(m)
  const sec = Math.round(s)
  return `${ref} ${deg}°${min}′${sec}″`
}

function parseExif(payload) {
  if (!startsWith(payload, 0, 'Exif\0\0') || payload.length < 16) return null
  const tiff = payload.subarray(6)
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  const le = tiff[0] === 0x49 && tiff[1] === 0x49
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d
  if (!le && !be) return null
  if (tiffU16(view, le, 2) !== 42) return null
  const ifd0 = tiffU32(view, le, 4)
  const seen = new Set()
  const entries = readIfd(view, le, ifd0, 0, seen)
  const result = {
    artist: '',
    description: '',
    software: '',
    orientation: 1,
    hasGps: false,
    gps: '',
  }
  let gpsOffset = -1
  for (const entry of entries) {
    if (entry.tag === 0x010e && entry.type === 2) result.description = asciiAt(view, entry.valueOffset, entry.nvals)
    if (entry.tag === 0x013b && entry.type === 2) result.artist = asciiAt(view, entry.valueOffset, entry.nvals)
    if (entry.tag === 0x0131 && entry.type === 2) result.software = asciiAt(view, entry.valueOffset, entry.nvals)
    if (entry.tag === 0x0112 && (entry.type === 3 || entry.type === 4)) {
      result.orientation = entry.type === 3 ? tiffU16(view, le, entry.valueOffset) : tiffU32(view, le, entry.valueOffset)
    }
    if (entry.tag === 0x8825) {
      result.hasGps = true
      gpsOffset = tiffU32(view, le, entry.valueOffset)
    }
  }
  if (gpsOffset >= 0) {
    const gpsEntries = readIfd(view, le, gpsOffset, 1, seen)
    let latRef = ''
    let lonRef = ''
    let lat = null
    let lon = null
    for (const entry of gpsEntries) {
      if (entry.tag === 1 && entry.type === 2) latRef = asciiAt(view, entry.valueOffset, entry.nvals)
      if (entry.tag === 3 && entry.type === 2) lonRef = asciiAt(view, entry.valueOffset, entry.nvals)
      if (entry.tag === 2 && entry.type === 5) lat = rationals(view, le, entry.valueOffset, entry.nvals)
      if (entry.tag === 4 && entry.type === 5) lon = rationals(view, le, entry.valueOffset, entry.nvals)
    }
    const latText = formatGps(latRef, lat)
    const lonText = formatGps(lonRef, lon)
    result.gps = [latText, lonText].filter(Boolean).join(', ')
  }
  return result
}

function xmpText(xml, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]{0,800}?<rdf:li[^>]*>([^<]{1,200})`, 'i')
  const match = xml.match(re)
  return match ? printable(match[1]) : ''
}

function classifyMarker(marker, payload) {
  if (marker === 0xfe) return { kind: 'comment', text: printable(decodeRaw(payload, 400)) }
  if (marker === 0xe0 && startsWith(payload, 0, 'JFIF\0')) return { kind: 'jfif' }
  if (marker === 0xe1 && startsWith(payload, 0, 'Exif\0\0')) {
    return { kind: 'exif', exif: parseExif(payload) }
  }
  if (marker === 0xe1 && startsWith(payload, 0, 'http://ns.adobe.com/xap/1.0/\0')) {
    const xml = decodeRaw(payload.subarray(29))
    return {
      kind: 'xmp',
      creator: xmpText(xml, 'dc:creator'),
      description: xmpText(xml, 'dc:description'),
    }
  }
  if (marker === 0xe2 && startsWith(payload, 0, 'ICC_PROFILE\0')) {
    return { kind: 'icc', hash: hashBytes(payload) }
  }
  if (marker === 0xed && startsWith(payload, 0, 'Photoshop 3.0\0')) return { kind: 'photoshop' }
  if (marker === 0xee) return { kind: 'adobe' }
  if (marker >= 0xe0 && marker <= 0xef) return { kind: 'app', app: marker - 0xe0 }
  return { kind: 'other' }
}

function trailingNote(bytes) {
  if (!bytes.length) return { text: '', kind: '' }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return { text: '', kind: 'jpeg' }
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return { text: '', kind: 'pdf' }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return { text: '', kind: 'zip' }
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return { text: '', kind: 'program' }
  if (bytes[0] === 0x3c) return { text: '', kind: 'markup' }
  const text = printable(decodeRaw(bytes.subarray(0, 80), 80))
  return { text, kind: text ? 'text' : 'binary' }
}

export function inspectJpeg(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new RejectedFile('This is not a JPEG. Flat copy takes a PDF or a JPEG.')
  }

  const segments = []
  let width = 0
  let height = 0
  let precision = 0
  let progressive = false
  let i = 2
  let eoi = -1

  const pushSegment = (marker, payload) => {
    const info = classifyMarker(marker, payload)
    segments.push({ marker, size: payload.length, ...info })
    if (SOF.has(marker) && payload.length >= 5) {
      precision = payload[0]
      height = u16(payload, 1)
      width = u16(payload, 3)
      progressive = marker === 0xc2 || marker === 0xc6 || marker === 0xca || marker === 0xce
    }
  }

  while (i < bytes.length) {
    if (bytes[i] !== 0xff) break
    while (i < bytes.length && bytes[i] === 0xff) i++
    if (i >= bytes.length) break
    const marker = bytes[i++]
    if (marker === 0xd9) {
      eoi = i
      break
    }
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue
    if (i + 2 > bytes.length) break
    const len = u16(bytes, i)
    if (len < 2 || i + len > bytes.length) break
    const payload = bytes.subarray(i + 2, i + len)
    pushSegment(marker, payload)
    i += len
    if (marker === 0xda) {
      while (i < bytes.length) {
        if (bytes[i] !== 0xff) {
          i++
          continue
        }
        let j = i + 1
        while (j < bytes.length && bytes[j] === 0xff) j++
        if (j >= bytes.length) {
          i = bytes.length
          break
        }
        const next = bytes[j]
        if (next === 0x00) {
          i = j + 1
          continue
        }
        i = j - 1
        break
      }
    }
  }

  const trailing = eoi >= 0 ? bytes.subarray(eoi) : new Uint8Array()
  const trail = trailingNote(trailing)
  const exif = segments.find((segment) => segment.kind === 'exif')?.exif || null
  const xmp = segments.find((segment) => segment.kind === 'xmp') || null

  return {
    kind: 'jpeg',
    width,
    height,
    precision,
    progressive,
    eoiFound: eoi >= 0,
    trailingBytes: trailing.length,
    trailingText: trail.text,
    trailingKind: trail.kind,
    segments,
    exif,
    xmpCreator: xmp?.creator || '',
    xmpDescription: xmp?.description || '',
    comments: segments.filter((segment) => segment.kind === 'comment').map((segment) => segment.text).filter(Boolean),
  }
}
