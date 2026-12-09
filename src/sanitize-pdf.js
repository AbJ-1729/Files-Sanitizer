import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  EncryptedPDFError,
} from 'pdf-lib'
import { cappedInflate } from './limits.js'
import { sanitizeJpeg } from './sanitize-jpeg.js'

const DANGEROUS_ACTIONS = new Set([
  'JavaScript',
  'Launch',
  'SubmitForm',
  'ImportData',
  'GoToR',
  'GoToE',
  'URI',
  'RichMediaExecute',
  'Rendition',
  'Movie',
  'Sound',
  'Hide',
  'ResetForm',
  'Trans',
  'SetOCGState',
  'GoTo3DView',
  'Named',
])

const DROP_ANNOT = new Set([
  'FileAttachment',
  'RichMedia',
  'Movie',
  'Sound',
  'Screen',
  '3D',
  'PrinterMark',
  'TrapNet',
  'Watermark',
  'Text',
  'Stamp',
  'Ink',
  'FreeText',
])

const NOTE_LABELS = {
  Text: 'Removed note',
  Stamp: 'Removed stamp',
  Ink: 'Removed ink',
  FreeText: 'Removed free text',
}

function nameOf(obj) {
  if (!obj || typeof obj.decodeText !== 'function') return ''
  return obj.decodeText().replace(/^\//, '')
}

function lookup(doc, value) {
  if (!value) return null
  return value instanceof PDFRef ? doc.context.lookup(value) : value
}

function asDict(obj) {
  if (!obj) return null
  if (obj instanceof PDFDict) return obj
  if (obj.dict instanceof PDFDict) return obj.dict
  return null
}

function lookupDict(doc, value) {
  return asDict(lookup(doc, value))
}

function resolvePdfName(doc, value) {
  return nameOf(lookup(doc, value))
}

function filterNames(doc, filter) {
  if (!filter) return []
  const obj = filter instanceof PDFRef ? doc.context.lookup(filter) : filter
  if (obj instanceof PDFName) return [nameOf(obj)]
  if (obj instanceof PDFArray) {
    const names = []
    for (let i = 0; i < obj.size(); i++) names.push(...filterNames(doc, obj.get(i)))
    return names
  }
  return []
}

function isDangerousAction(doc, action, seen = new Set()) {
  if (!action) return false
  if (seen.size > 200) throw refuse('This PDF has an action chain that cannot be checked. There is no download.', 'action')
  if (action instanceof PDFRef) {
    const key = action.toString()
    if (seen.has(key)) return false
    seen.add(key)
  }
  const obj = lookup(doc, action)
  if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) {
      if (isDangerousAction(doc, obj.get(i), seen)) return true
    }
    return false
  }
  const dict = asDict(obj)
  if (!dict) return false
  if (DANGEROUS_ACTIONS.has(resolvePdfName(doc, dict.get(PDFName.of('S'))))) return true
  if (dict.has(PDFName.of('JS')) || dict.has(PDFName.of('JavaScript'))) return true
  if (dict.has(PDFName.of('Next')) && isDangerousAction(doc, dict.get(PDFName.of('Next')), seen)) return true
  return false
}

function stripOutlines(doc, node, depth, seen) {
  if (!node || depth > 40) return
  const key = node instanceof PDFRef ? node.toString() : ''
  if (key && seen.has(key)) return
  if (key) seen.add(key)
  const dict = lookupDict(doc, node)
  if (!dict) return
  if (isDangerousAction(doc, dict.get(PDFName.of('A')))) dict.delete(PDFName.of('A'))
  if (dict.has(PDFName.of('AA'))) dict.delete(PDFName.of('AA'))
  stripOutlines(doc, dict.get(PDFName.of('First')), depth + 1, seen)
  stripOutlines(doc, dict.get(PDFName.of('Next')), depth + 1, seen)
}

function unsafeKind(doc, dict) {
  const subtype = resolvePdfName(doc, dict.get(PDFName.of('Subtype')))
  const filters = filterNames(doc, dict.get(PDFName.of('Filter')))
  if (subtype === 'PS') return 'ps'
  if (filters.includes('JBIG2Decode')) return 'jbig2'
  if (filters.includes('JPXDecode')) return 'jpx'
  return ''
}

function markUnsafe(found, kind) {
  if (kind === 'jbig2') found.jbig2 = true
  if (kind === 'jpx') found.jpx = true
  if (kind === 'ps') found.ps = true
}

function stripResources(doc, resources, seen, found) {
  if (!resources) return
  const mark = resources instanceof PDFRef ? resources.toString() : ''
  if (mark && seen.has(mark)) return
  if (mark) seen.add(mark)
  const xobjects = lookupDict(doc, resources.get(PDFName.of('XObject')))
  if (xobjects) {
    for (const key of [...xobjects.keys()]) {
      const obj = lookup(doc, xobjects.get(key))
      const dict = asDict(obj)
      if (!dict) continue
      const kind = unsafeKind(doc, dict)
      if (kind) {
        xobjects.delete(key)
        markUnsafe(found, kind)
        continue
      }
      const mask = lookup(doc, dict.get(PDFName.of('SMask')))
      const maskDict = asDict(mask)
      const maskKind = maskDict && unsafeKind(doc, maskDict)
      if (maskKind) {
        dict.delete(PDFName.of('SMask'))
        markUnsafe(found, maskKind)
      }
      if (resolvePdfName(doc, dict.get(PDFName.of('Subtype'))) === 'Form') {
        stripResources(doc, lookupDict(doc, dict.get(PDFName.of('Resources'))), seen, found)
      }
    }
  }
  const patterns = lookupDict(doc, resources.get(PDFName.of('Pattern')))
  if (patterns) {
    for (const key of [...patterns.keys()]) {
      const dict = asDict(lookup(doc, patterns.get(key)))
      if (!dict) continue
      const kind = unsafeKind(doc, dict)
      if (kind) {
        patterns.delete(key)
        markUnsafe(found, kind)
        continue
      }
      stripResources(doc, lookupDict(doc, dict.get(PDFName.of('Resources'))), seen, found)
    }
  }
  const states = lookupDict(doc, resources.get(PDFName.of('ExtGState')))
  if (states) {
    for (const key of [...states.keys()]) {
      const dict = asDict(lookup(doc, states.get(key)))
      if (!dict) continue
      const mask = asDict(lookup(doc, dict.get(PDFName.of('SMask'))))
      const kind = mask && unsafeKind(doc, mask)
      if (kind) {
        dict.delete(PDFName.of('SMask'))
        markUnsafe(found, kind)
      }
    }
  }
}

function stripUnsafe(doc, pageNode) {
  const found = { jbig2: false, jpx: false, ps: false }
  const seen = new Set()
  let node = pageNode
  for (let guard = 0; node && guard < 6; guard++) {
    stripResources(doc, lookupDict(doc, node.get(PDFName.of('Resources'))), seen, found)
    const parent = lookupDict(doc, node.get(PDFName.of('Parent')))
    if (!parent || parent === node) break
    node = parent
  }
  return found
}

function streamText(doc, value) {
  const obj = lookup(doc, value)
  if (!obj) return ''
  if (obj instanceof PDFArray) {
    let text = ''
    for (let i = 0; i < obj.size(); i++) text += streamText(doc, obj.get(i))
    return text
  }
  if (!obj.contents) return ''
  const dict = asDict(obj)
  const filters = filterNames(doc, dict && dict.get(PDFName.of('Filter')))
  try {
    const data = filters.includes('FlateDecode') ? cappedInflate(obj.contents) : obj.contents
    let text = ''
    const limit = Math.min(data.length, 2_000_000)
    for (let i = 0; i < limit; i++) text += String.fromCharCode(data[i])
    return text
  } catch (error) {
    if (error?.code === 'size' || error?.code === 'unreadable') throw error
    return ''
  }
}

function pageShowsText(doc, pageNode) {
  return /\b(?:Tj|TJ)\b/.test(streamText(doc, pageNode.get(PDFName.of('Contents'))))
}

function fileNameOf(doc, value) {
  const obj = lookup(doc, value)
  const dict = asDict(obj)
  if (!dict) return nameOf(obj)
  return [dict.get(PDFName.of('UF')), dict.get(PDFName.of('F')), dict.get(PDFName.of('Desc'))]
    .map((entry) => {
      const named = lookup(doc, entry)
      return named && typeof named.decodeText === 'function' ? named.decodeText() : ''
    })
    .join(' ')
}

function namesInvoice(doc, value) {
  const obj = lookup(doc, value)
  if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) if (namesInvoice(doc, obj.get(i))) return true
    return false
  }
  return /invoice/i.test(fileNameOf(doc, value))
}

function stripCarriers(doc, pageNode) {
  let invoice = false
  const seen = new Set()
  const visit = (value) => {
    if (!value) return
    if (value instanceof PDFRef) {
      const key = value.toString()
      if (seen.has(key)) return
      seen.add(key)
      visit(lookup(doc, value))
      return
    }
    const dict = asDict(value)
    if (!dict) {
      if (value instanceof PDFArray) {
        for (let i = 0; i < value.size(); i++) visit(value.get(i))
      }
      return
    }
    for (const name of ['AF', 'PieceInfo', 'Thumb', 'Alternates', 'OPI']) {
      const key = PDFName.of(name)
      if (!dict.has(key)) continue
      if (name === 'AF' && namesInvoice(doc, dict.get(key))) invoice = true
      dict.delete(key)
    }
    for (const key of [...dict.keys()]) visit(dict.get(key))
  }
  visit(pageNode)
  return invoice
}

function usageSplits(doc, dict) {
  const usage = lookupDict(doc, dict.get(PDFName.of('Usage')))
  if (!usage) return false
  const view = lookupDict(doc, usage.get(PDFName.of('View')))
  const print = lookupDict(doc, usage.get(PDFName.of('Print')))
  if (!view || !print) return false
  const viewState = resolvePdfName(doc, view.get(PDFName.of('ViewState')))
  const printState = resolvePdfName(doc, print.get(PDFName.of('PrintState')))
  return Boolean(viewState && printState && viewState !== printState)
}

function stripOptionalContent(doc) {
  const catalog = doc.catalog
  const props = lookupDict(doc, catalog.get(PDFName.of('OCProperties')))
  let split = false
  const seen = new Set()
  const visit = (value) => {
    if (!value) return
    if (value instanceof PDFRef) {
      const key = value.toString()
      if (seen.has(key)) return
      seen.add(key)
      visit(lookup(doc, value))
      return
    }
    if (value instanceof PDFArray) {
      for (let i = 0; i < value.size(); i++) visit(value.get(i))
      return
    }
    const dict = asDict(value)
    if (!dict) return
    if (usageSplits(doc, dict)) split = true
    if (dict.has(PDFName.of('Usage'))) dict.delete(PDFName.of('Usage'))
    if (dict.has(PDFName.of('AS'))) dict.delete(PDFName.of('AS'))
  }
  visit(props)
  for (const page of doc.getPages()) visit(page.node)
  if (split) throw refuse('This PDF prints a different page than it shows. There is no download.', 'ocg')
  catalog.delete(PDFName.of('OCProperties'))
}

async function rebuildJpegs(doc) {
  let found = false
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const dict = asDict(obj)
    if (!dict || !obj.contents) continue
    if (resolvePdfName(doc, dict.get(PDFName.of('Subtype'))) !== 'Image') continue
    const filters = filterNames(doc, dict.get(PDFName.of('Filter')))
    if (!filters.includes('DCTDecode')) continue
    found = true
    if (filters.length !== 1 || typeof createImageBitmap !== 'function') {
      throw refuse('This PDF has a JPEG picture that could not be rebuilt. There is no download.', 'jpeg')
    }
    const rebuilt = await sanitizeJpeg(obj.contents)
    obj.contents = rebuilt.bytes
    dict.set(PDFName.of('Width'), doc.context.obj(rebuilt.width))
    dict.set(PDFName.of('Height'), doc.context.obj(rebuilt.height))
    dict.delete(PDFName.of('DecodeParms'))
  }
  return found
}

function assertClean(doc) {
  const found = { jbig2: false, jpx: false, ps: false }
  const seen = new Set()
  for (const page of doc.getPages()) stripResources(doc, lookupDict(doc, page.node.get(PDFName.of('Resources'))), seen, found)
  if (found.jbig2 || found.jpx || found.ps) {
    throw refuse('An unsafe image stream is still in the PDF. There is no download.', 'image')
  }
  if (isDangerousAction(doc, doc.catalog.get(PDFName.of('OpenAction')))) {
    throw refuse('A dangerous action is still in the PDF. There is no download.', 'action')
  }
  if (isDangerousAction(doc, doc.catalog.get(PDFName.of('AA')))) {
    throw refuse('A dangerous action is still in the PDF. There is no download.', 'action')
  }
  for (const page of doc.getPages()) {
    const annots = page.node.Annots()
    if (!annots) continue
    for (let i = 0; i < annots.size(); i++) {
      const annot = lookupDict(doc, annots.get(i))
      if (!annot) continue
      if (isDangerousAction(doc, annot.get(PDFName.of('A'))) || isDangerousAction(doc, annot.get(PDFName.of('AA')))) {
        throw refuse('A dangerous action is still in the PDF. There is no download.', 'action')
      }
    }
  }
}

function stripAnnots(doc, pageNode) {
  const annots = pageNode.Annots()
  if (!annots) return { widgets: false, actions: false, attachments: false, notes: [] }
  const keep = []
  const found = { widgets: false, actions: false, attachments: false, notes: [] }
  let redact = false
  for (let i = 0; i < annots.size(); i++) {
    const ref = annots.get(i)
    const annot = lookupDict(doc, ref)
    if (!annot) continue
    const subtype = resolvePdfName(doc, annot.get(PDFName.of('Subtype')))
    if (subtype === 'Redact') {
      redact = true
      continue
    }
    if (DROP_ANNOT.has(subtype)) {
      if (subtype === 'FileAttachment') found.attachments = true
      if (NOTE_LABELS[subtype]) found.notes.push(NOTE_LABELS[subtype])
      continue
    }
    if (subtype === 'Widget' || annot.has(PDFName.of('FT'))) {
      found.widgets = true
      continue
    }
    if (annot.has(PDFName.of('AA'))) annot.delete(PDFName.of('AA'))
    if (isDangerousAction(doc, annot.get(PDFName.of('A')))) {
      annot.delete(PDFName.of('A'))
      found.actions = true
    }
    const stillLinked = annot.has(PDFName.of('A')) || annot.has(PDFName.of('Dest'))
    if (subtype === 'Link' && !stillLinked) continue
    keep.push(ref)
  }
  if (redact && pageShowsText(doc, pageNode)) {
    throw refuse('This PDF has a redaction mark over text. There is no download.', 'redact')
  }
  if (keep.length) pageNode.set(PDFName.of('Annots'), doc.context.obj(keep))
  else pageNode.delete(PDFName.of('Annots'))
  return found
}

const INFO_KEYS = new Set([
  'Title',
  'Author',
  'Subject',
  'Keywords',
  'Creator',
  'Producer',
  'CreationDate',
  'ModDate',
  'Trapped',
])

function infoKey(name) {
  if (!name || typeof name.decodeText !== 'function') return ''
  return name.decodeText().replace(/^\//, '')
}

function isInfoKey(name) {
  const text = infoKey(name)
  return INFO_KEYS.has(text) || text.startsWith('PTEX.') || text.startsWith('AAPL:')
}

function blankMetadata(stream) {
  const dict = stream?.dict
  if (!dict || !stream.contents) return
  const type = nameOf(dict.get(PDFName.of('Type')))
  const subtype = nameOf(dict.get(PDFName.of('Subtype')))
  if (type !== 'Metadata' && subtype !== 'XML') return
  stream.contents = new Uint8Array(0)
  dict.delete(PDFName.of('Filter'))
  dict.delete(PDFName.of('DecodeParms'))
}

function dropInfoValue(doc, value) {
  if (!(value instanceof PDFRef)) return
  const obj = doc.context.lookup(value)
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    doc.context.delete(value)
    return
  }
  if (!(obj instanceof PDFArray)) return
  for (let i = 0; i < obj.size(); i++) {
    const item = obj.get(i)
    const resolved = item instanceof PDFRef ? doc.context.lookup(item) : item
    if (!(resolved instanceof PDFString) && !(resolved instanceof PDFHexString)) return
  }
  for (let i = 0; i < obj.size(); i++) dropInfoValue(doc, obj.get(i))
  doc.context.delete(value)
}

function stripDict(doc, dict, seen) {
  if (!dict || seen.has(dict)) return
  seen.add(dict)
  for (const key of [...dict.keys()]) {
    if (!isInfoKey(key)) continue
    dropInfoValue(doc, dict.get(key))
    dict.delete(key)
  }
  for (const key of [...dict.keys()]) {
    const value = dict.get(key)
    if (value instanceof PDFDict) stripDict(doc, value, seen)
    else if (value instanceof PDFArray) stripArray(doc, value, seen)
    else if (value?.dict instanceof PDFDict) {
      blankMetadata(value)
      stripDict(doc, value.dict, seen)
    }
  }
}

function stripArray(doc, array, seen) {
  if (!array || seen.has(array)) return
  seen.add(array)
  for (let i = 0; i < array.size(); i++) {
    const value = array.get(i)
    if (value instanceof PDFDict) stripDict(doc, value, seen)
    else if (value instanceof PDFArray) stripArray(doc, value, seen)
    else if (value?.dict instanceof PDFDict) {
      blankMetadata(value)
      stripDict(doc, value.dict, seen)
    }
  }
}

function stripDocumentInfo(doc) {
  const seen = new Set()
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict) stripDict(doc, obj, seen)
    else if (obj?.dict instanceof PDFDict) {
      blankMetadata(obj)
      stripDict(doc, obj.dict, seen)
    }
  }
  const trailer = doc.context.lookup(doc.context.trailerInfo?.Info)
  if (trailer instanceof PDFDict) {
    for (const key of [...trailer.keys()]) trailer.delete(key)
  }
}

function refuse(message, code) {
  const error = new Error(message)
  error.code = code
  return error
}

export async function sanitizePdf(input, onProgress) {
  const report = async (fraction) => {
    if (typeof onProgress === 'function') await onProgress(fraction)
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  let src
  try {
    src = await PDFDocument.load(bytes, { updateMetadata: false })
  } catch (error) {
    if (error instanceof EncryptedPDFError || error?.name === 'EncryptedPDFError') {
      throw refuse('This PDF needs a password. There is no download, and we are not calling it safe.', 'password')
    }
    throw refuse('This PDF could not be rebuilt. There is no download, and we are not calling it safe.', 'parse')
  }

  if (src.getPageCount() < 1) {
    throw refuse('This PDF has no pages. There is no download.', 'empty')
  }
  await report(0.15)

  const catalog = src.catalog
  catalog.delete(PDFName.of('OpenAction'))
  catalog.delete(PDFName.of('AA'))
  catalog.delete(PDFName.of('AcroForm'))
  catalog.delete(PDFName.of('Metadata'))

  const names = lookupDict(src, catalog.get(PDFName.of('Names')))
  if (names) {
    names.delete(PDFName.of('JavaScript'))
    names.delete(PDFName.of('EmbeddedFiles'))
  }
  stripOutlines(src, catalog.get(PDFName.of('Outlines')), 0, new Set())
  await report(0.3)

  stripOptionalContent(src)
  let droppedJbig2 = false
  let droppedJpx = false
  let droppedPs = false
  let removedInvoice = false
  const notes = []
  const pages = src.getPages()
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index]
    page.node.delete(PDFName.of('AA'))
    const annots = stripAnnots(src, page.node)
    notes.push(...annots.notes)
    const unsafe = stripUnsafe(src, page.node)
    droppedJbig2 = droppedJbig2 || unsafe.jbig2
    droppedJpx = droppedJpx || unsafe.jpx
    droppedPs = droppedPs || unsafe.ps
    if (stripCarriers(src, page.node)) removedInvoice = true
    await report(0.3 + (0.2 * (index + 1)) / pages.length)
  }

  const dst = await PDFDocument.create()
  const copied = await dst.copyPages(src, src.getPageIndices())
  await report(0.7)
  for (const page of copied) dst.addPage(page)
  stripDocumentInfo(dst)
  for (const page of dst.getPages()) {
    const unsafe = stripUnsafe(dst, page.node)
    droppedJbig2 = droppedJbig2 || unsafe.jbig2
    droppedJpx = droppedJpx || unsafe.jpx
    droppedPs = droppedPs || unsafe.ps
    if (stripCarriers(dst, page.node)) removedInvoice = true
  }
  await rebuildJpegs(dst)
  assertClean(dst)
  await report(0.85)
  const saved = await dst.save({ useObjectStreams: false })
  const check = await PDFDocument.load(saved, { updateMetadata: false })
  assertClean(check)
  await report(1)
  return { bytes: saved, droppedJbig2, droppedJpx, droppedPs, removedInvoice, notes }
}
