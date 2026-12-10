import { asciiIncludes, inspectPdf } from './inspect-pdf.js'
import { inspectJpeg } from './inspect-jpeg.js'
import { inspectGif } from './gif.js'
import { inspectWebp } from './webp.js'
import { inspectPng } from './png.js'

function quoted(value) {
  const clean = String(value).replace(/\s+/g, ' ').trim()
  return `“${clean.length > 80 ? `${clean.slice(0, 79)}…` : clean}”`
}

function clip(value, limit = 72) {
  const clean = String(value).replace(/\s+/g, ' ').trim()
  if (clean.length <= limit) return { shown: clean, hint: '' }
  return { shown: `${clean.slice(0, limit - 1)}…`, hint: clean }
}

function found(label, value) {
  const { shown, hint } = clip(value)
  return { tone: 'removed', line: `Found ${label}: ${shown}`, hint }
}

function removed(line, hint = '') {
  return { tone: 'removed', line, hint }
}

function removedValue(label, value) {
  const { shown, hint } = clip(value)
  return removed(`${label}: ${shown}`, hint)
}

export function notCleanedLine(reason) {
  const text = String(reason || 'the file could not be rebuilt').replace(/\s+/g, ' ').trim().replace(/\.+$/, '')
  return `Not cleaned: ${text}.`
}

export function textProblem({ preview, literals, invisible, outside, bidi }) {
  const lines = []
  const shown = String(preview || '').replace(/\s+/g, ' ').trim()
  const read = (literals || []).join(' ').replace(/\s+/g, ' ').trim()
  if (shown.split(' ').length >= 4 && read.split(' ').length >= 4) {
    const sampleA = shown.slice(0, 24)
    const sampleB = read.slice(0, 24)
    if (!shown.includes(sampleB) && !read.includes(sampleA)) {
      lines.push('The preview text does not match a second read.')
    }
  }
  if (invisible) lines.push('The text is drawn invisibly.')
  if (outside) lines.push('The text is outside the page.')
  if (bidi) lines.push('The text contains a hidden direction mark.')
  return lines
}

export function httpHref(value) {
  try {
    const url = new URL(String(value).trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.href
  } catch {
    return ''
  }
}

export function describePdf(report) {
  const items = []
  const names = report.names
  const scripts = report.scriptTexts || []
  if (names.OpenAction && scripts.length) {
    for (const text of scripts) items.push(found('open script', text))
  } else if (scripts.length) {
    for (const text of scripts) items.push(found('script', text))
  } else if (names.JavaScript || names.JS) {
    items.push(removed('Removed script'))
  }
  if (names.OpenAction && !scripts.length) {
    const actions = report.openActions || []
    if (actions.length) {
      for (const action of actions) items.push(removedValue('Removed open action', action))
    } else items.push(removed('Removed open action'))
  }
  if (names.AA) items.push(removed('Removed automatic actions'))
  if (names.Launch) items.push(removed('Removed launch action'))
  if (names.SubmitForm) items.push(removed('Removed form submit'))
  if (names.ImportData) items.push(removed('Removed data import'))
  if (names.GoToR || names.GoToE) items.push(removed('Removed link to another file'))
  const links = report.uris || []
  if (links.length) {
    for (const url of links) {
      const item = removed('Removed web link')
      const href = httpHref(url)
      if (href) item.href = href
      items.push(item)
    }
  } else if (names.URI) items.push(removed('Removed web link'))
  if (names.RichMedia || names.RichMediaExecute || names.Movie || names.Sound) items.push(removed('Removed embedded media'))
  if (names.XFA) items.push(removed('Removed XFA form'))
  if (names.EmbeddedFile || names.EmbeddedFiles) items.push(removed('Removed attachment'))
  if (names.JBIG2Decode) items.push(removed('Removed JBIG2 image'))
  if (names.JPXDecode) items.push(removed('Removed JPEG 2000 image'))
  if (names.AcroForm) items.push(removed('Removed form'))
  if (names.Encrypt) items.push(removed('Removed encryption flags'))
  for (const key of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate']) {
    if (report.info[key]) items.push(found(key.toLowerCase(), report.info[key]))
  }
  if (report.preambleBytes > 0) items.push(removed(`Removed ${report.preambleBytes} bytes before the PDF`))
  if (report.eofCount > 1) items.push(removed('Removed earlier saved layers', `${report.eofCount} end markers`))
  if (report.trailingText) items.push(found('trailing text', report.trailingText))
  else if (report.trailingBytes > 0) items.push(removed(`Removed ${report.trailingBytes} bytes after the PDF`))
  return items
}

export function describeJpeg(report) {
  const items = []
  const exif = report.exif
  if (exif?.artist) items.push(found('artist', exif.artist))
  if (exif?.description) items.push(found('description', exif.description))
  if (exif?.software) items.push(found('software', exif.software))
  if (exif?.hasGps) {
    if (exif.gps) items.push(found('location', exif.gps))
    else items.push(removed('Removed location'))
  }
  if (exif && !exif.artist && !exif.description && !exif.software && !exif.hasGps) {
    items.push(removed('Removed camera details'))
  }
  if (report.xmpCreator) items.push(found('XMP creator', report.xmpCreator))
  if (report.xmpDescription) items.push(found('XMP description', report.xmpDescription))
  if (!report.xmpCreator && !report.xmpDescription && report.segments.some((segment) => segment.kind === 'xmp')) {
    items.push(removed('Removed XMP packet'))
  }
  for (const comment of report.comments) {
    if (comment) items.push(found('comment', comment))
  }
  if (report.segments.some((segment) => segment.kind === 'icc')) items.push(removed('Removed color profile'))
  if (report.segments.some((segment) => segment.kind === 'photoshop')) items.push(removed('Removed Photoshop block'))
  if (report.segments.some((segment) => segment.kind === 'app')) items.push(removed('Removed extra marker'))
  if (report.trailingText) items.push(found('trailing text', report.trailingText))
  else if (report.trailingKind === 'jpeg') items.push(removed('Removed a second picture after the JPEG'))
  else if (report.trailingBytes > 0) items.push(removed(`Removed ${report.trailingBytes} bytes after the JPEG`))
  return items
}

function infoBlob(info) {
  return Object.values(info || {}).join('\n')
}

function check(label, pass) {
  return { label, pass, tone: pass ? 'clear' : 'bad', eyebrow: pass ? 'Clear' : 'Still there' }
}

export function verifyPdf(outBytes, source, sourceBytes) {
  let out
  try {
    out = inspectPdf(outBytes)
  } catch (error) {
    return { ok: false, checks: [check(error.message || 'The download is not a readable PDF', false)] }
  }
  const checks = []
  checks.push(check('No JavaScript in the download', !(out.names.JavaScript || out.names.JS)))
  checks.push(check('No auto-open action', out.names.OpenAction === 0))
  checks.push(check('No request to launch a program', out.names.Launch === 0))
  checks.push(check('No attachments', out.names.EmbeddedFile === 0 && out.names.EmbeddedFiles === 0))
  checks.push(check('No bytes after the end marker', out.trailingBytes === 0))
  if (source?.names?.JBIG2Decode) {
    checks.push(check('JBIG2 picture data is not in the download', out.names.JBIG2Decode === 0))
  }
  if (source?.names?.AcroForm || source?.names?.XFA) {
    checks.push(check('No form dictionary', out.names.AcroForm === 0 && out.names.XFA === 0))
  }
  const fields = [
    ['Title', 'title'],
    ['Author', 'author'],
    ['Subject', 'subject'],
    ['Keywords', 'keywords'],
    ['Creator', 'creator'],
    ['Producer', 'producer'],
    ['CreationDate', 'creation date'],
    ['ModDate', 'mod date'],
  ]
  const leaked = []
  for (const [key, label] of fields) {
    const value = source?.info?.[key]
    if (!value || value.trim().length < 3) continue
    const gone = !asciiIncludes(outBytes, value) && !infoBlob(out.info).includes(value)
    if (!gone) leaked.push(label)
  }
  for (const label of leaked) checks.push(check(`Still contains ${label}`, false))
  if (leaked.length === 0 && fields.some(([key]) => source?.info?.[key] && source.info[key].trim().length >= 3)) {
    checks.push(check('Original document details are not in the download', true))
  }
  if (sourceBytes && asciiIncludes(sourceBytes, 'fixture script')) {
    checks.push(check('The original script text is not in the download', !asciiIncludes(outBytes, 'fixture script')))
  }
  return { ok: checks.every((entry) => entry.pass), checks }
}

export function verifyJpeg(outBytes, source) {
  let out
  try {
    out = inspectJpeg(outBytes)
  } catch (error) {
    return { ok: false, checks: [check(error.message || 'The download is not a readable JPEG', false)] }
  }
  const checks = []
  const hasExif = out.segments.some((segment) => segment.kind === 'exif')
  const hasXmp = out.segments.some((segment) => segment.kind === 'xmp')
  const sourceIcc = new Set((source?.segments || []).filter((segment) => segment.kind === 'icc').map((segment) => segment.hash))
  const copiedIcc = out.segments.some((segment) => segment.kind === 'icc' && sourceIcc.has(segment.hash))
  const hasPs = out.segments.some((segment) => segment.kind === 'photoshop')
  checks.push(check('No camera-details block', !hasExif))
  checks.push(check('No location tag', !out.exif?.hasGps))
  checks.push(check('No XMP packet', !hasXmp))
  checks.push(check('No comment', out.comments.length === 0))
  checks.push(check('Original color profile was not copied', !copiedIcc))
  checks.push(check('No Photoshop block', !hasPs))
  checks.push(check('No bytes after the end of the picture', out.trailingBytes === 0 && out.eoiFound))
  if (source?.exif?.artist) {
    checks.push(check(`Artist ${quoted(source.exif.artist)} is not in the download`, !asciiIncludes(outBytes, source.exif.artist)))
  }
  if (source?.xmpCreator) {
    checks.push(check(`XMP creator ${quoted(source.xmpCreator)} is not in the download`, !asciiIncludes(outBytes, source.xmpCreator)))
  }
  for (const comment of source?.comments || []) {
    if (comment.length >= 3) {
      checks.push(check(`Comment ${quoted(comment)} is not in the download`, !asciiIncludes(outBytes, comment)))
    }
  }
  if (source?.trailingText && source.trailingText.length >= 3) {
    checks.push(check(`Trailing text ${quoted(source.trailingText)} is not in the download`, !asciiIncludes(outBytes, source.trailingText)))
  }
  if (source?.width && source?.height && out.width && out.height) {
    const close = Math.abs(out.width - source.width) <= 2 && Math.abs(out.height - source.height) <= 2
    checks.push(check('The picture keeps its width and height', close))
  }
  return { ok: checks.every((entry) => entry.pass), checks }
}

export function describePng(report) {
  const items = []
  for (const text of report.texts || []) items.push(found('PNG text', text))
  if (report.compressedText) items.push(removed('Removed compressed PNG text'))
  if (report.exif) items.push(removed('Removed PNG EXIF'))
  if (report.iccp) items.push(removed('Removed color profile'))
  if (report.time) items.push(removed('Removed PNG timestamp'))
  if (report.trailing) items.push(removed(`Removed ${report.trailing} bytes after the PNG`))
  if (!items.length && report.textChunks) items.push(removed('Removed PNG text chunk'))
  return items
}

export function verifyPng(bytes) {
  let out
  try {
    out = inspectPng(bytes)
  } catch (error) {
    return { ok: false, checks: [check(error.message || 'The download is not a PNG', false)] }
  }
  const checks = [
    check('No text chunks', out.textChunks === 0),
    check('No EXIF chunk', !out.exif),
    check('No color profile', !out.iccp),
    check('No bytes after IEND', out.trailing === 0 && out.ended),
  ]
  return { ok: checks.every((entry) => entry.pass), checks }
}

export function describeGif(report) {
  const items = []
  for (const text of report.commentTexts || []) items.push(found('GIF comment', text))
  if ((report.comments || 0) > (report.commentTexts || []).length) items.push(removed('Removed GIF comment'))
  if (report.apps) items.push(removed('Removed GIF application block'))
  if (report.plain) items.push(removed('Removed GIF plain-text block'))
  if (report.trailing) items.push(removed(`Removed ${report.trailing} bytes after the GIF`))
  for (const frame of report.fastFrames || []) items.push(removed(`Frame ${frame.index} was ${frame.delay} ms`))
  return items
}

export function verifyGif(bytes) {
  let out
  try {
    out = inspectGif(bytes)
  } catch (error) {
    return { ok: false, checks: [check(error.message || 'The download is not a GIF', false)] }
  }
  const checks = [
    check('No comment blocks', out.comments === 0),
    check('No extra application blocks', out.apps === 0),
    check('No plain-text extension', out.plain === 0),
    check('No bytes after the trailer', out.trailing === 0 && out.trailerFound),
  ]
  return { ok: checks.every((entry) => entry.pass), checks }
}

export function describeWebp(report) {
  const items = []
  for (const tag of report.dropped || []) items.push(removed(`Removed ${tag} chunk`))
  if (report.trailing) items.push(removed(`Removed ${report.trailing} bytes after the WebP`))
  for (const frame of report.fastFrames || []) items.push(removed(`Frame ${frame.index} was ${frame.delay} ms`))
  return items
}

export function verifyWebp(bytes) {
  let out
  try {
    out = inspectWebp(bytes)
  } catch (error) {
    return { ok: false, checks: [check(error.message || 'The download is not a WebP', false)] }
  }
  const checks = [
    check('No EXIF, XMP, or other extra chunks', out.dropped.length === 0),
    check('No bytes after the container', out.trailing === 0),
  ]
  return { ok: checks.every((entry) => entry.pass), checks }
}

export function describeBmp() {
  return [removed('Removed BMP header')]
}
