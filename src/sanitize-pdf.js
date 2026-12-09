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
])

function nameOf(obj) {
  if (!obj || typeof obj.decodeText !== 'function') return ''
  return obj.decodeText().replace(/^\//, '')
}

function lookupDict(doc, value) {
  if (!value) return null
  const obj = value instanceof PDFRef ? doc.context.lookup(value) : value
  return obj instanceof PDFDict ? obj : null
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

function isDangerousAction(doc, action, depth = 0) {
  if (!action || depth > 8) return false
  const dict = lookupDict(doc, action)
  if (!dict) {
    const obj = action instanceof PDFRef ? doc.context.lookup(action) : action
    if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) {
        if (isDangerousAction(doc, obj.get(i), depth + 1)) return true
      }
    }
    return false
  }
  if (DANGEROUS_ACTIONS.has(nameOf(dict.get(PDFName.of('S'))))) return true
  if (dict.has(PDFName.of('JS')) || dict.has(PDFName.of('JavaScript'))) return true
  if (dict.has(PDFName.of('Next')) && isDangerousAction(doc, dict.get(PDFName.of('Next')), depth + 1)) return true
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

function stripJbig2(doc, pageNode) {
  let removed = false
  let node = pageNode
  for (let guard = 0; node && guard < 6; guard++) {
    const resources = lookupDict(doc, node.get(PDFName.of('Resources')))
    const xobjects = resources && lookupDict(doc, resources.get(PDFName.of('XObject')))
    if (xobjects) {
      for (const key of [...xobjects.keys()]) {
        const image = lookupDict(doc, xobjects.get(key))
        if (!image) continue
        const subtype = nameOf(image.get(PDFName.of('Subtype')))
        const filters = filterNames(doc, image.get(PDFName.of('Filter')))
        if (subtype === 'Image' && filters.includes('JBIG2Decode')) {
          xobjects.delete(key)
          removed = true
        }
      }
    }
    const parent = lookupDict(doc, node.get(PDFName.of('Parent')))
    if (!parent || parent === node) break
    node = parent
  }
  return removed
}

function stripAnnots(doc, pageNode) {
  const annots = pageNode.Annots()
  if (!annots) return { widgets: false, actions: false, attachments: false }
  const keep = []
  const found = { widgets: false, actions: false, attachments: false }
  for (let i = 0; i < annots.size(); i++) {
    const ref = annots.get(i)
    const annot = lookupDict(doc, ref)
    if (!annot) continue
    const subtype = nameOf(annot.get(PDFName.of('Subtype')))
    if (DROP_ANNOT.has(subtype)) {
      if (subtype === 'FileAttachment') found.attachments = true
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

  let droppedJbig2 = false
  const pages = src.getPages()
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index]
    page.node.delete(PDFName.of('AA'))
    stripAnnots(src, page.node)
    if (stripJbig2(src, page.node)) droppedJbig2 = true
    await report(0.3 + (0.25 * (index + 1)) / pages.length)
  }

  const dst = await PDFDocument.create()
  const copied = await dst.copyPages(src, src.getPageIndices())
  await report(0.75)
  for (const page of copied) dst.addPage(page)
  stripDocumentInfo(dst)
  await report(0.85)
  const saved = await dst.save({ useObjectStreams: false })
  await report(1)
  return { bytes: saved, droppedJbig2 }
}
