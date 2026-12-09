import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { inspectPdf } from '../src/inspect-pdf.js'
import { inspectJpeg } from '../src/inspect-jpeg.js'
import { describeJpeg, describePdf, verifyJpeg, verifyPdf } from '../src/report.js'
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
  doc.setProducer('Flat copy')
  const bytes = await doc.save({ useObjectStreams: false })
  const source = inspectPdf(await buildPdfFixture())
  const verdict = verifyPdf(bytes, source, new Uint8Array())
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
