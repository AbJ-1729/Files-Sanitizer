import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, PDFName, PDFRawStream, PDFString } from 'pdf-lib'
import { inspectPdf } from '../src/inspect-pdf.js'
import { inspectJpeg } from '../src/inspect-jpeg.js'
import { describeJpeg, describePdf, notCleanedLine, textProblem, verifyJpeg, verifyPdf } from '../src/report.js'
import { sanitizePdf } from '../src/sanitize-pdf.js'
import {
  SCRIPT,
  buildJpegFixture,
  buildPdfFixture,
  pdfWithHiddenScript,
  pdfWithScriptInsideImageStream,
} from '../scripts/fixture-builders.js'
import jpeg from 'jpeg-js'

test('pdf fixture exposes an open-action script and document details', async () => {
  const bytes = await buildPdfFixture()
  const report = inspectPdf(bytes)
  assert.ok(report.names.JavaScript >= 1)
  assert.ok(report.names.JS >= 1)
  assert.ok(report.names.OpenAction >= 1)
  assert.equal(report.info.Author, 'Fixture Author')
  assert.equal(report.info.Title, 'Fixture - quarterly note')
  assert.match(Buffer.from(bytes).toString('latin1'), /fixture script/)
  const described = describePdf(report).map((item) => item.line).join(' ')
  assert.match(described, /Found open script:/)
  assert.match(described, /Found author: Fixture Author/)
  assert.ok(report.names.FontFile2 >= 1 || report.names.FontFile >= 1)
  assert.equal(SCRIPT.includes('not an exploit'), true)
})

test('open action and web link keep their text', async () => {
  const doc = await PDFDocument.create()
  const page = doc.addPage([200, 200])
  const open = doc.context.obj({
    Type: 'Action',
    S: 'Named',
    N: 'Print',
  })
  doc.catalog.set(PDFName.of('OpenAction'), doc.context.register(open))
  const longUrl = `https://example.com/${'a'.repeat(90)}`
  const link = doc.context.register(doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [0, 0, 10, 10],
    A: doc.context.obj({
      Type: 'Action',
      S: 'URI',
      URI: PDFString.of(longUrl),
    }),
  }))
  page.node.set(PDFName.of('Annots'), doc.context.obj([link]))
  const bytes = await doc.save({ useObjectStreams: false })
  const items = describePdf(inspectPdf(bytes))
  const action = items.find((item) => item.line.startsWith('Removed open action'))
  const linkLine = items.find((item) => item.line.startsWith('Removed web link'))
  assert.ok(action, items.map((item) => item.line).join(' | '))
  assert.equal(action.line, 'Removed open action: Print')
  assert.equal(action.hint, '')
  assert.ok(linkLine, items.map((item) => item.line).join(' | '))
  assert.equal(linkLine.line, 'Removed web link')
  assert.equal(linkLine.href, longUrl)
})

test('only an http or https address is a web link', () => {
  const items = describePdf({
    names: { URI: 2, OpenAction: 0 },
    info: {},
    uris: ['https://example.com/papers/1', 'javascript:alert(1)'],
  }).filter((item) => item.line === 'Removed web link')
  assert.equal(items.length, 2)
  assert.equal(items[0].href, 'https://example.com/papers/1')
  assert.equal(items[1].href, undefined)
})

test('an uncleaned file is one short line', () => {
  assert.equal(notCleanedLine('this PDF needs a password'), 'Not cleaned: this PDF needs a password.')
  assert.equal(notCleanedLine('this is RTF').toLowerCase().includes('no download'), false)
})

test('text checks are one line each and do not refuse a cleaned file', () => {
  assert.deepEqual(textProblem({ preview: 'hello', literals: [], invisible: false, outside: false, bidi: true }), [
    'The text contains a hidden direction mark.',
  ])
  assert.deepEqual(textProblem({ preview: 'hello', literals: [], invisible: true, outside: false, bidi: false }), [
    'The text is drawn invisibly.',
  ])
  assert.deepEqual(textProblem({ preview: 'hello', literals: [], invisible: false, outside: true, bidi: false }), [
    'The text is outside the page.',
  ])
  assert.deepEqual(textProblem({
    preview: 'the preview says one thing here',
    literals: ['a completely different sentence'],
    invisible: false,
    outside: false,
    bidi: false,
  }), [
    'The preview text does not match a second read.',
  ])
  assert.deepEqual(textProblem({
    preview: 'the preview says one thing here',
    literals: ['a completely different sentence'],
    invisible: true,
    outside: true,
    bidi: true,
  }), [
    'The preview text does not match a second read.',
    'The text is drawn invisibly.',
    'The text is outside the page.',
    'The text contains a hidden direction mark.',
  ])
  assert.deepEqual(textProblem({
    preview: 'Keep this sentence.',
    literals: ['Keep this sentence.'],
    invisible: false,
    outside: false,
    bidi: false,
  }), [])
  for (const line of textProblem({
    preview: 'the preview says one thing here',
    literals: ['a completely different sentence'],
    invisible: true,
    outside: true,
    bidi: true,
  })) {
    assert.equal(line.includes('There is no download'), false)
  }
})

test('an indirect launch action is not left in the rebuilt PDF', async () => {
  const { PDFDocument, PDFName, PDFString } = await import('pdf-lib')
  const doc = await PDFDocument.create()
  const page = doc.addPage([200, 200])
  const kind = doc.context.register(PDFName.of('Launch'))
  const action = doc.context.obj({ Type: 'Action', F: PDFString.of('notes.exe') })
  action.set(PDFName.of('S'), kind)
  const link = doc.context.register(doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [0, 0, 10, 10],
    A: action,
  }))
  page.node.set(PDFName.of('Annots'), doc.context.obj([link]))
  const source = await doc.save({ useObjectStreams: false })
  const { bytes } = await sanitizePdf(source)
  const report = inspectPdf(bytes)
  assert.equal(report.names.Launch, 0)
})

test('pdf rebuild reports progress as each step finishes', async () => {
  const source = await buildPdfFixture()
  const marks = []
  await sanitizePdf(source, (fraction) => {
    marks.push(fraction)
  })
  assert.ok(marks.length >= 4)
  assert.equal(marks.at(-1), 1)
  assert.ok(marks[0] > 0 && marks[0] < 1)
  for (let index = 1; index < marks.length; index++) assert.ok(marks[index] >= marks[index - 1])
})

test('obfuscated PDF names are counted after hex decoding', () => {
  const bytes = new TextEncoder().encode('%PDF-1.7\n/J#61vaScript\n/Open#41ction\n%%EOF\n')
  const report = inspectPdf(bytes)
  assert.equal(report.names.JavaScript, 1)
  assert.equal(report.names.OpenAction, 1)
})

test('whitespace after the end marker is not trailing data', () => {
  const bytes = new TextEncoder().encode('%PDF-1.4\n%%EOF\n\n')
  const report = inspectPdf(bytes)
  assert.equal(report.trailingBytes, 0)
  assert.equal(report.eofCount, 1)
})

test('bytes after the end marker are reported', () => {
  const bytes = new TextEncoder().encode('%PDF-1.4\n%%EOF\nHELLO')
  const report = inspectPdf(bytes)
  assert.equal(report.trailingBytes, 5)
})

test('a script packed in a Flate stream is still found', () => {
  const report = inspectPdf(pdfWithHiddenScript())
  assert.ok(report.flateScanned >= 1)
  assert.ok(report.names.JavaScript >= 1)
})

test('the same name inside an image stream is not treated as an action', () => {
  const report = inspectPdf(pdfWithScriptInsideImageStream())
  assert.equal(report.names.JavaScript, 0)
})

test('a clean pdf-lib file passes the download checks', async () => {
  const doc = await PDFDocument.create()
  doc.addPage([200, 200])
  doc.setTitle('')
  doc.setAuthor('')
  doc.setSubject('')
  doc.setKeywords([])
  doc.setCreator('none')
  doc.setProducer('none')
  doc.setCreationDate(new Date('1999-01-01T00:00:00Z'))
  doc.setModificationDate(new Date('1999-01-01T00:00:00Z'))
  const bytes = await doc.save({ useObjectStreams: false })
  const source = inspectPdf(await buildPdfFixture())
  const verdict = verifyPdf(bytes, source, new Uint8Array())
  assert.equal(verdict.ok, true, verdict.checks.filter((item) => !item.pass).map((item) => item.label).join('; '))
})

test('each leftover info field is its own line', async () => {
  const doc = await PDFDocument.create()
  doc.addPage([200, 200])
  doc.setTitle('Only Title ZZQQ')
  doc.setAuthor('Only Author ZZQQ')
  const bytes = await doc.save({ useObjectStreams: false })
  const verdict = verifyPdf(bytes, inspectPdf(bytes), bytes)
  const lines = verdict.checks.filter((item) => !item.pass).map((item) => item.label)
  assert.ok(lines.includes('Still contains title'))
  assert.ok(lines.includes('Still contains author'))
  assert.equal(lines.some((line) => line.includes(',')), false)
})

test('sanitized pdf strips info fields copied with the page', async () => {
  const doc = await PDFDocument.create()
  const page = doc.addPage([200, 200])
  doc.setTitle('Trailer Title ZZQQ')
  doc.setAuthor('Trailer Author ZZQQ')
  const embedded = doc.context.obj({
    Title: PDFString.of('Embedded Title ZZQQ'),
    Author: PDFString.of('Embedded Author ZZQQ'),
    Creator: PDFString.of('Embedded Creator ZZQQ'),
    Producer: PDFString.of('Embedded Producer ZZQQ'),
    Subject: PDFString.of('Embedded Subject ZZQQ'),
    Keywords: PDFString.of('Embedded Keywords ZZQQ'),
    CreationDate: PDFString.of('D:20000101120000Z'),
    ModDate: PDFString.of('D:20000101120001Z'),
  })
  page.node.set(PDFName.of('PieceInfo'), doc.context.register(embedded))
  const xml = new TextEncoder().encode('<?xml version="1.0"?><dc:title>Embedded XMP Title ZZQQ</dc:title><dc:creator>Embedded XMP Creator ZZQQ</dc:creator>')
  const meta = PDFRawStream.of(doc.context.obj({
    Type: 'Metadata',
    Subtype: 'XML',
    Length: xml.length,
  }), xml)
  page.node.set(PDFName.of('Metadata'), doc.context.register(meta))
  const source = await doc.save({ useObjectStreams: false })
  const { bytes } = await sanitizePdf(source)
  const latin = Buffer.from(bytes).toString('latin1')
  for (const phrase of [
    'Trailer Title ZZQQ',
    'Trailer Author ZZQQ',
    'Embedded Title ZZQQ',
    'Embedded Author ZZQQ',
    'Embedded Creator ZZQQ',
    'Embedded Producer ZZQQ',
    'Embedded Subject ZZQQ',
    'Embedded Keywords ZZQQ',
    'Embedded XMP Title ZZQQ',
    'Embedded XMP Creator ZZQQ',
    'D:20000101120000Z',
    'D:20000101120001Z',
  ]) {
    assert.equal(latin.includes(phrase), false, phrase)
  }
  const cleaned = inspectPdf(bytes)
  for (const key of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate']) {
    assert.equal(cleaned.info[key], '', key)
  }
  const verdict = verifyPdf(bytes, inspectPdf(source), source)
  assert.equal(verdict.ok, true, verdict.checks.filter((item) => !item.pass).map((item) => item.label).join('; '))
})

test('sanitized pdf drops the script and keeps the embedded font', async () => {
  const source = await buildPdfFixture()
  const { bytes } = await sanitizePdf(source)
  const sourceReport = inspectPdf(source)
  const verdict = verifyPdf(bytes, sourceReport, source)
  assert.equal(verdict.ok, true, verdict.checks.filter((item) => !item.pass).map((item) => item.label).join('; '))
  const cleaned = inspectPdf(bytes)
  assert.equal(cleaned.names.JavaScript, 0)
  assert.equal(cleaned.names.JS, 0)
  assert.equal(cleaned.names.OpenAction, 0)
  assert.equal(cleaned.info.Author, '')
  assert.equal(cleaned.trailingBytes, 0)
  assert.ok(cleaned.names.FontFile2 >= 1 || cleaned.names.FontFile >= 1)
  const described = describePdf(sourceReport).map((item) => item.line).join(' ')
  assert.match(described, /Found author: Fixture Author/)
})

test('jpeg fixture keeps a picture plus metadata and trailing bytes', () => {
  const bytes = buildJpegFixture()
  const report = inspectJpeg(bytes)
  assert.equal(report.width, 480)
  assert.equal(report.height, 320)
  assert.equal(report.exif.artist, 'Fixture Author')
  assert.equal(report.exif.description, 'Fixture photo')
  assert.equal(report.exif.hasGps, true)
  assert.match(report.exif.gps, /N 1°2′3″/)
  assert.match(report.exif.gps, /W 4°5′6″/)
  assert.equal(report.xmpCreator, 'Fixture Author')
  assert.equal(report.xmpDescription, 'Fixture photo note')
  assert.deepEqual(report.comments, ['Fixture comment'])
  assert.ok(report.trailingBytes > 0)
  assert.match(report.trailingText, /FIXTURE-TRAILING-NOT-IMAGE/)
  const described = describeJpeg(report).map((item) => item.line).join(' | ')
  assert.match(described, /Found artist: Fixture Author/)
  assert.match(described, /Found location:/)
  assert.match(described, /Found comment: Fixture comment/)
  assert.match(described, /Found trailing text: FIXTURE-TRAILING-NOT-IMAGE/)
})

test('a pixel re-encode drops jpeg metadata and trailing bytes', () => {
  const fixture = buildJpegFixture()
  const source = inspectJpeg(fixture)
  const decoded = jpeg.decode(fixture, { useTArray: true })
  const encoded = jpeg.encode({ data: decoded.data, width: decoded.width, height: decoded.height }, 85)
  const verdict = verifyJpeg(encoded.data, source)
  assert.equal(verdict.ok, true, verdict.checks.filter((item) => !item.pass).map((item) => item.label).join('; '))
  const cleaned = inspectJpeg(encoded.data)
  assert.equal(cleaned.trailingBytes, 0)
  assert.equal(cleaned.exif, null)
})
