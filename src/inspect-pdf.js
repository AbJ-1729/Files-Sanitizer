import { cappedInflate, MAX_STREAM, tooLarge } from './limits.js'

const INFO_KEYS = new Set([
  'Title',
  'Author',
  'Subject',
  'Keywords',
  'Creator',
  'Producer',
  'CreationDate',
  'ModDate',
])

const WATCHED = [
  'JS',
  'JavaScript',
  'OpenAction',
  'AA',
  'Launch',
  'SubmitForm',
  'ImportData',
  'GoToR',
  'GoToE',
  'URI',
  'RichMedia',
  'RichMediaExecute',
  'XFA',
  'EmbeddedFiles',
  'EmbeddedFile',
  'JBIG2Decode',
  'JPXDecode',
  'Encrypt',
  'ObjStm',
  'AcroForm',
  'Movie',
  'Sound',
  'FontFile',
  'FontFile2',
  'FontFile3',
  'JS',
]


export class RejectedFile extends Error {
  constructor(message) {
    super(message)
    this.name = 'RejectedFile'
  }
}

function isWs(b) {
  return b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20
}

function isDelim(b) {
  return isWs(b) || b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b || b === 0x5d || b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25
}

function isHex(b) {
  return (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66)
}

function hexVal(b) {
  if (b >= 0x30 && b <= 0x39) return b - 0x30
  if (b >= 0x41 && b <= 0x46) return b - 0x41 + 10
  return b - 0x61 + 10
}

function isOctal(b) {
  return b >= 0x30 && b <= 0x37
}

function decodeMaybeUtf16(s) {
  if (s.length >= 2 && s.charCodeAt(0) === 0xfe && s.charCodeAt(1) === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < s.length; i += 2) {
      out += String.fromCharCode((s.charCodeAt(i) << 8) | s.charCodeAt(i + 1))
    }
    return out
  }
  return s
}

function findAscii(bytes, needle, from = 0, limit = bytes.length) {
  const end = Math.min(bytes.length, limit)
  outer: for (let i = from; i + needle.length <= end; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

function findPdfHeader(bytes) {
  const needle = [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-
  const limit = Math.min(bytes.length, 1024)
  return findAscii(bytes, needle, 0, limit)
}

function readVersion(bytes, at) {
  let i = at + 5
  let v = ''
  while (i < bytes.length && v.length < 8 && bytes[i] >= 0x20 && bytes[i] < 0x7f && bytes[i] !== 0x25) {
    if (bytes[i] === 0x0a || bytes[i] === 0x0d) break
    v += String.fromCharCode(bytes[i])
    i++
  }
  return v.trim()
}

function countMarker(bytes, marker) {
  const n = []
  for (let i = 0; i < marker.length; i++) n.push(marker.charCodeAt(i))
  const hits = []
  let from = 0
  while (from < bytes.length) {
    const at = findAscii(bytes, n, from)
    if (at < 0) break
    hits.push(at)
    from = at + n.length
  }
  return hits
}

function latin1Slice(bytes, start, end) {
  let s = ''
  for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i])
  return s
}

function findStreamBodies(bytes) {
  const ranges = []
  const token = [0x73, 0x74, 0x72, 0x65, 0x61, 0x6d] // stream
  let from = 0
  while (from < bytes.length) {
    const at = findAscii(bytes, token, from)
    if (at < 0) break
    if (at > 0 && !isDelim(bytes[at - 1])) {
      from = at + token.length
      continue
    }
    let p = at + token.length
    if (bytes[p] === 0x0d) p++
    if (bytes[p] === 0x0a) p++
    else {
      from = at + token.length
      continue
    }
    const windowStart = Math.max(0, at - 500)
    const dict = latin1Slice(bytes, windowStart, at)
    const dictStart = Math.max(dict.lastIndexOf('<<'), dict.lastIndexOf('obj'))
    const local = dictStart >= 0 ? dict.slice(dictStart) : dict
    const indirect = /\/Length\s+\d+\s+\d+\s+R/.test(local)
    const lens = [...local.matchAll(/\/Length\s+(\d+)/g)]
    if (!lens.length || indirect) {
      from = at + token.length
      continue
    }
    const len = Number(lens[lens.length - 1][1])
    if (Number.isFinite(len) && len > MAX_STREAM) throw tooLarge('stream')
    if (!Number.isFinite(len) || len < 0 || p + len > bytes.length) {
      from = at + token.length
      continue
    }
    const flate = /\/FlateDecode/.test(local)
    const image = /\/Subtype\s*\/Image/.test(local)
    ranges.push({ start: p, end: p + len, flate, image, compressed: len })
    from = p + len
  }
  return ranges
}

function gaps(length, ranges) {
  const sorted = [...ranges].sort((a, b) => a.start - b.start)
  const out = []
  let cursor = 0
  for (const range of sorted) {
    if (range.start > cursor) out.push([cursor, range.start])
    cursor = Math.max(cursor, range.end)
  }
  if (cursor < length) out.push([cursor, length])
  return out
}

function readLiteral(bytes, i) {
  let j = i + 1
  let depth = 1
  let out = ''
  while (j < bytes.length && depth > 0 && out.length < 500) {
    const b = bytes[j]
    if (b === 0x5c) {
      const n = bytes[j + 1]
      if (n === undefined) break
      if (n === 0x6e) {
        out += '\n'
        j += 2
        continue
      }
      if (n === 0x72) {
        out += '\r'
        j += 2
        continue
      }
      if (n === 0x74) {
        out += '\t'
        j += 2
        continue
      }
      if (n === 0x28 || n === 0x29 || n === 0x5c) {
        out += String.fromCharCode(n)
        j += 2
        continue
      }
      if (n === 0x0a) {
        j += 2
        continue
      }
      if (n === 0x0d) {
        j += 2
        if (bytes[j] === 0x0a) j++
        continue
      }
      if (isOctal(n)) {
        let oct = String.fromCharCode(n)
        let k = j + 2
        for (let t = 0; t < 2 && k < bytes.length && isOctal(bytes[k]); t++, k++) {
          oct += String.fromCharCode(bytes[k])
        }
        out += String.fromCharCode(parseInt(oct, 8) & 0xff)
        j = k
        continue
      }
      out += String.fromCharCode(n)
      j += 2
      continue
    }
    if (b === 0x28) {
      depth++
      out += '('
      j++
      continue
    }
    if (b === 0x29) {
      depth--
      if (depth === 0) {
        j++
        break
      }
      out += ')'
      j++
      continue
    }
    out += String.fromCharCode(b)
    j++
  }
  return { text: decodeMaybeUtf16(out), next: j }
}

function readHexString(bytes, i) {
  let j = i + 1
  let hex = ''
  while (j < bytes.length && bytes[j] !== 0x3e && j - i < 4000) {
    if (isHex(bytes[j])) hex += String.fromCharCode(bytes[j])
    j++
  }
  if (bytes[j] === 0x3e) j++
  if (hex.length % 2) hex += '0'
  let s = ''
  for (let k = 0; k < hex.length; k += 2) {
    s += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16))
  }
  return { text: decodeMaybeUtf16(s), next: j }
}

function readName(bytes, i) {
  let j = i + 1
  let name = ''
  while (j < bytes.length && !isDelim(bytes[j]) && name.length < 80) {
    if (bytes[j] === 0x23 && j + 2 < bytes.length && isHex(bytes[j + 1]) && isHex(bytes[j + 2])) {
      name += String.fromCharCode((hexVal(bytes[j + 1]) << 4) | hexVal(bytes[j + 2]))
      j += 3
    } else {
      name += String.fromCharCode(bytes[j])
      j++
    }
  }
  return { name, next: j }
}

function blankInfo() {
  return {
    Title: '',
    Author: '',
    Subject: '',
    Keywords: '',
    Creator: '',
    Producer: '',
    CreationDate: '',
    ModDate: '',
  }
}

function skipWs(bytes, i) {
  while (i < bytes.length && isWs(bytes[i])) i++
  return i
}

function readableValue(value) {
  const clean = String(value || '').replace(/\0/g, '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  let readable = 0
  const sample = Math.min(clean.length, 80)
  for (let i = 0; i < sample; i++) {
    const code = clean.charCodeAt(i)
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code < 127) || code > 160) readable++
  }
  if (!sample || readable / sample < 0.85) return ''
  return clean.length > 4000 ? clean.slice(0, 4000) : clean
}

const BIDI = /[\u202A-\u202E\u2066-\u2069]/

function noteLiteral(extras, value) {
  if (!extras) return
  if (BIDI.test(value)) extras.bidi = true
  const clean = readableValue(value)
  if (!clean || clean.length < 4) return
  let letters = 0
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i)
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) letters += 1
  }
  if (letters / clean.length < 0.6) return
  if (!/^[A-Za-z0-9 .,:'"!?()/-]+$/.test(clean)) return
  rememberText(extras.literals, clean, 40)
}

function noteInvisible(bytes, extras) {
  const limit = Math.min(bytes.length, 250000)
  let text = ''
  for (let i = 0; i < limit; i++) text += String.fromCharCode(bytes[i])
  if (/\b3\s+Tr\b/.test(text)) extras.invisible = true
}

function rememberText(list, value, limit) {
  const clean = readableValue(value)
  if (!clean || list.includes(clean) || list.length >= limit) return
  list.push(clean)
}

function readRefToken(bytes, i) {
  i = skipWs(bytes, i)
  if (i >= bytes.length || bytes[i] < 0x30 || bytes[i] > 0x39) return null
  let num = 0
  const numStart = i
  while (i < bytes.length && bytes[i] >= 0x30 && bytes[i] <= 0x39 && i - numStart < 10) {
    num = num * 10 + (bytes[i] - 0x30)
    i++
  }
  const genAt = skipWs(bytes, i)
  if (genAt === i || bytes[genAt] < 0x30 || bytes[genAt] > 0x39) return null
  let gen = 0
  let j = genAt
  while (j < bytes.length && bytes[j] >= 0x30 && bytes[j] <= 0x39 && j - genAt < 6) {
    gen = gen * 10 + (bytes[j] - 0x30)
    j++
  }
  const rAt = skipWs(bytes, j)
  if (bytes[rAt] !== 0x52) return null
  if (rAt + 1 < bytes.length && !isDelim(bytes[rAt + 1])) return null
  return { num, gen, next: rAt + 1 }
}

function objectOffset(extras, bytes, num, gen) {
  if (!extras.objects) extras.objects = new Map()
  const key = `${num}:${gen}`
  if (extras.objects.has(key)) return extras.objects.get(key)
  const marker = `${num} ${gen} obj`
  const needle = Array.from(marker, (ch) => ch.charCodeAt(0))
  let from = 0
  let at = -1
  while (from < bytes.length) {
    const found = findAscii(bytes, needle, from)
    if (found < 0) break
    if (found === 0 || isWs(bytes[found - 1])) {
      at = found + needle.length
      break
    }
    from = found + 1
  }
  extras.objects.set(key, at)
  return at
}

function textFromObject(bytes, i) {
  i = skipWs(bytes, i)
  if (i >= bytes.length) return ''
  if (bytes[i] === 0x28) return readLiteral(bytes, i).text
  if (bytes[i] === 0x3c && bytes[i + 1] !== 0x3c) return readHexString(bytes, i).text
  if (bytes[i] !== 0x3c || bytes[i + 1] !== 0x3c) return ''
  let j = i + 2
  let depth = 1
  let length = -1
  let flate = false
  const end = Math.min(bytes.length, i + 200000)
  while (j < end && depth > 0) {
    if (bytes[j] === 0x3c && bytes[j + 1] === 0x3c) {
      depth++
      j += 2
      continue
    }
    if (bytes[j] === 0x3e && bytes[j + 1] === 0x3e) {
      depth--
      j += 2
      continue
    }
    if (bytes[j] === 0x2f) {
      const named = readName(bytes, j)
      if (depth === 1 && named.name === 'Length') {
        const ref = readRefToken(bytes, named.next)
        if (!ref) {
          let k = skipWs(bytes, named.next)
          let n = 0
          let saw = false
          while (k < bytes.length && bytes[k] >= 0x30 && bytes[k] <= 0x39) {
            saw = true
            n = n * 10 + (bytes[k] - 0x30)
            k++
          }
          if (saw) length = n
        }
      } else if (named.name === 'FlateDecode') flate = true
      j = Math.max(named.next, j + 1)
      continue
    }
    j++
  }
  const marker = [0x73, 0x74, 0x72, 0x65, 0x61, 0x6d]
  const at = findAscii(bytes, marker, j, Math.min(bytes.length, j + 40))
  if (at < 0 || length < 0 || at > j + 40) return ''
  let p = at + marker.length
  if (bytes[p] === 0x0d) p++
  if (bytes[p] !== 0x0a || p + length > bytes.length) return ''
  p++
  let data = bytes.subarray(p, p + length)
  if (flate) {
    try {
      data = cappedInflate(data)
    } catch {
      return ''
    }
  }
  let text = ''
  const limit = Math.min(data.length, 4000)
  for (let n = 0; n < limit; n++) text += String.fromCharCode(data[n])
  return text
}

function actionDictText(bytes, i, fileBytes, extras) {
  let j = i + 2
  let depth = 1
  let type = ''
  let detail = ''
  let capture = ''
  const end = Math.min(bytes.length, i + 200000)
  while (j < end && depth > 0) {
    j = skipWs(bytes, j)
    if (j >= end) break
    const b = bytes[j]
    if (b === 0x25) {
      while (j < bytes.length && bytes[j] !== 0x0a && bytes[j] !== 0x0d) j++
      continue
    }
    if (b === 0x3c && bytes[j + 1] === 0x3c) {
      depth++
      j += 2
      continue
    }
    if (b === 0x3e && bytes[j + 1] === 0x3e) {
      depth--
      j += 2
      capture = ''
      continue
    }
    if (b === 0x2f) {
      const named = readName(bytes, j)
      j = Math.max(named.next, j + 1)
      if (capture === 'type') {
        type = named.name
        capture = ''
        continue
      }
      if (capture === 'name') {
        if (!detail) detail = named.name
        capture = ''
        continue
      }
      if (named.name === 'S') capture = 'type'
      else if (named.name === 'N') capture = 'name'
      else if (named.name === 'JS' || named.name === 'URI' || named.name === 'F' || named.name === 'D') capture = named.name
      else capture = ''
      continue
    }
    if (b === 0x28 || (b === 0x3c && bytes[j + 1] !== 0x3c)) {
      const read = b === 0x28 ? readLiteral(bytes, j) : readHexString(bytes, j)
      j = Math.max(read.next, j + 1)
      const text = read.text.replace(/\0/g, '').trim()
      if (text && (capture === 'JS' || capture === 'URI' || capture === 'F' || capture === 'D') && !detail) detail = text
      if (text && capture === 'URI') rememberText(extras.uris, text, 12)
      capture = ''
      continue
    }
    const ref = readRefToken(bytes, j)
    if (ref && (capture === 'JS' || capture === 'URI' || capture === 'F' || capture === 'D')) {
      const at = objectOffset(extras, fileBytes, ref.num, ref.gen)
      const text = at < 0 ? '' : textFromObject(fileBytes, at).replace(/\0/g, '').trim()
      if (text && !detail) detail = text
      if (text && capture === 'URI') rememberText(extras.uris, text, 12)
      capture = ''
      j = ref.next
      continue
    }
    if (!isDelim(b)) {
      while (j < bytes.length && !isDelim(bytes[j])) j++
    } else j++
    capture = ''
  }
  return (detail || type).replace(/\s+/g, ' ').trim()
}

function readOpenAction(bytes, i, fileBytes, extras, depth = 0) {
  if (!bytes || depth > 2) return ''
  i = skipWs(bytes, i)
  if (i >= bytes.length) return ''
  if (bytes[i] === 0x3c && bytes[i + 1] === 0x3c) return actionDictText(bytes, i, fileBytes, extras)
  const ref = readRefToken(bytes, i)
  if (ref) {
    const at = objectOffset(extras, fileBytes, ref.num, ref.gen)
    if (at < 0) return ''
    return readOpenAction(fileBytes, at, fileBytes, extras, depth + 1)
  }
  if (bytes[i] === 0x2f) return readName(bytes, i).name
  return ''
}

function walk(bytes, counts, info, scripts, extras, fileBytes) {
  let i = 0
  let pending = null
  let list = false
  const takeString = (text) => {
    if (!pending) return
    const clean = text.replace(/\0/g, '').trim()
    if (!clean) {
      if (!list) pending = null
      return
    }
    if (pending === 'Script') {
      if (scripts.length < 4 && !scripts.includes(clean)) scripts.push(clean)
      pending = null
      return
    }
    if (pending === 'URI') {
      rememberText(extras.uris, clean, 12)
      pending = null
      return
    }
    if (pending === 'Keywords') {
      info.Keywords = info.Keywords ? `${info.Keywords}, ${clean}` : clean
    } else if (!info[pending]) {
      info[pending] = clean
    }
    if (!list) pending = null
  }

  while (i < bytes.length) {
    const b = bytes[i]
    if (isWs(b)) {
      i++
      continue
    }
    if (b === 0x25) {
      while (i < bytes.length && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++
      continue
    }
    if (b === 0x28) {
      const lit = readLiteral(bytes, i)
      noteLiteral(extras, lit.text)
      takeString(lit.text)
      i = Math.max(lit.next, i + 1)
      continue
    }
    if (b === 0x3c && bytes[i + 1] !== 0x3c) {
      const hex = readHexString(bytes, i)
      noteLiteral(extras, hex.text)
      takeString(hex.text)
      i = Math.max(hex.next, i + 1)
      continue
    }
    if (b === 0x3c && bytes[i + 1] === 0x3c) {
      i += 2
      continue
    }
    if (b === 0x3e && bytes[i + 1] === 0x3e) {
      pending = null
      list = false
      i += 2
      continue
    }
    if (b === 0x5b) {
      if (pending) list = true
      i++
      continue
    }
    if (b === 0x5d) {
      pending = null
      list = false
      i++
      continue
    }
    if (b === 0x2f) {
      const named = readName(bytes, i)
      if (named.name) counts[named.name] = (counts[named.name] || 0) + 1
      if (named.name === 'JS') {
        pending = 'Script'
        list = false
      } else if (named.name === 'URI') {
        pending = 'URI'
        list = false
      } else if (INFO_KEYS.has(named.name)) {
        pending = named.name
        list = false
      } else {
        pending = null
        list = false
      }
      if (named.name === 'OpenAction') {
        try {
          const action = readOpenAction(bytes, named.next, fileBytes, extras)
          if (action) rememberText(extras.openActions, action, 4)
        } catch {
          /* the open-action name is already counted */
        }
      }
      i = Math.max(named.next, i + 1)
      continue
    }
    if (!isDelim(b)) {
      if (pending === 'URI' || pending === 'Script') {
        const ref = readRefToken(bytes, i)
        if (ref) {
          const at = objectOffset(extras, fileBytes, ref.num, ref.gen)
          const text = readableValue(at < 0 ? '' : textFromObject(fileBytes, at))
          if (pending === 'URI') rememberText(extras.uris, text, 12)
          else if (text && scripts.length < 4 && !scripts.includes(text)) scripts.push(text)
          pending = null
          list = false
          i = Math.max(ref.next, i + 1)
          continue
        }
      }
      while (i < bytes.length && !isDelim(bytes[i])) i++
      pending = null
      list = false
      continue
    }
    pending = null
    i++
  }
}

function readableText(bytes) {
  if (!bytes.length) return ''
  let readable = 0
  let text = ''
  const limit = Math.min(bytes.length, 80)
  for (let i = 0; i < limit; i++) {
    const byte = bytes[i]
    if (byte >= 32 && byte < 127) {
      readable += 1
      text += String.fromCharCode(byte)
    } else if (byte === 9 || byte === 10 || byte === 13) {
      text += ' '
    }
  }
  const clean = text.replace(/\s+/g, ' ').trim()
  if (limit === 0 || readable / limit < 0.85 || clean.length < 3) return ''
  return clean
}

function emptyCounts() {
  const counts = {}
  for (const name of WATCHED) counts[name] = 0
  return counts
}

export function inspectPdf(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const headerAt = findPdfHeader(bytes)
  if (headerAt < 0) {
    throw new RejectedFile('This is not a PDF. Flat copy takes a PDF or a JPEG.')
  }

  const counts = emptyCounts()
  const info = blankInfo()
  const scripts = []
  const extras = { uris: [], openActions: [], objects: new Map(), literals: [], bidi: false, invisible: false }
  const bodies = findStreamBodies(bytes)
  let flateScanned = 0

  for (const [start, end] of gaps(bytes.length, bodies)) {
    const slice = bytes.subarray(start, end)
    noteInvisible(slice, extras)
    walk(slice, counts, info, scripts, extras, bytes)
  }

  for (const body of bodies) {
    if (!body.flate || body.image) continue
    let inflated
    try {
      inflated = cappedInflate(bytes.subarray(body.start, body.end))
    } catch (error) {
      const text = `${error?.name || ''} ${error?.message || ''}`
      if (error?.name === 'RangeError' || /memory|allocation|array buffer/i.test(text)) {
        const tooBig = new Error('This file is too big for this browser tab. It was not uploaded.')
        tooBig.code = 'tab'
        throw tooBig
      }
      const unread = new Error('A compressed section could not be read. There is no download, and the file was not uploaded.')
      unread.code = 'unreadable'
      throw unread
    }
    flateScanned++
    noteInvisible(inflated, extras)
    walk(inflated, counts, info, scripts, extras, bytes)
  }

  const eofs = countMarker(bytes, '%%EOF')
  let trailingBytes = 0
  let trailingText = ''
  if (eofs.length) {
    let end = eofs[eofs.length - 1] + 5
    while (end < bytes.length && isWs(bytes[end])) end++
    trailingBytes = bytes.length - end
    if (trailingBytes > 0) trailingText = readableText(bytes.subarray(end, Math.min(bytes.length, end + 80)))
  }

  let preambleBytes = 0
  for (let i = 0; i < headerAt; i++) {
    if (!isWs(bytes[i])) {
      preambleBytes = headerAt
      break
    }
  }

  const watched = {}
  for (const name of WATCHED) watched[name] = counts[name] || 0

  return {
    kind: 'pdf',
    version: readVersion(bytes, headerAt),
    headerAt,
    preambleBytes,
    eofCount: eofs.length,
    trailingBytes,
    trailingText,
    scriptTexts: scripts,
    openActions: extras.openActions,
    uris: extras.uris,
    literals: extras.literals,
    bidi: extras.bidi,
    invisible: extras.invisible,
    names: watched,
    info,
    flateScanned,
    streamCount: bodies.length,
  }
}

export function asciiIncludes(bytes, phrase) {
  if (!phrase) return false
  const needle = [...new TextEncoder().encode(phrase)]
  return findAscii(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), needle) >= 0
}
