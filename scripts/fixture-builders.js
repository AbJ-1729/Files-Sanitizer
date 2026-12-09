import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { deflate } from 'pako'
import {
  PDFDocument,
  PDFName,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import jpeg from 'jpeg-js'

const SCRIPT = '/* fixture script: not an exploit */'

function findFont() {
  try {
    const listed = execSync('fc-list "Noto Sans:style=Regular" file', { encoding: 'utf8' })
    const line = listed.split('\n').find((entry) => entry.includes('.ttf') || entry.includes('.otf'))
    return line ? line.split(':')[0].trim() : ''
  } catch {
    return ''
  }
}

export async function buildPdfFixture() {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  doc.setTitle('Fixture - quarterly note')
  doc.setAuthor('Fixture Author')
  doc.setSubject('Harmless active-content fixture')
  doc.setKeywords(['fixture', 'sanitizer'])
  doc.setCreator('Flat copy fixture maker')

  const fontPath = findFont()
  const font = fontPath
    ? await doc.embedFont(readFileSync(fontPath))
    : await doc.embedFont(StandardFonts.Helvetica)

  const page = doc.addPage([612, 792])
  page.drawRectangle({ x: 0, y: 0, width: 612, height: 792, color: rgb(0.97, 0.95, 0.91) })
  page.drawRectangle({ x: 0, y: 720, width: 612, height: 72, color: rgb(0.61, 0.18, 0.1) })
  page.drawText('Keep this sentence.', {
    x: 72,
    y: 640,
    size: 32,
    font,
    color: rgb(0.11, 0.1, 0.08),
  })
  page.drawText('Visible on the page. The script is not.', {
    x: 72,
    y: 600,
    size: 16,
    font,
    color: rgb(0.28, 0.24, 0.2),
  })

  const action = doc.context.obj({
    Type: 'Action',
    S: 'JavaScript',
    JS: PDFString.of(SCRIPT),
  })
  doc.catalog.set(PDFName.of('OpenAction'), doc.context.register(action))
  return doc.save({ useObjectStreams: false })
}

function u16le(n) {
  const buf = Buffer.alloc(2)
  buf.writeUInt16LE(n)
  return buf
}

function u32le(n) {
  const buf = Buffer.alloc(4)
  buf.writeUInt32LE(n >>> 0)
  return buf
}

function ifdEntry(tag, type, count, value) {
  const entry = Buffer.alloc(12)
  entry.writeUInt16LE(tag, 0)
  entry.writeUInt16LE(type, 2)
  entry.writeUInt32LE(count, 4)
  value.copy(entry, 8)
  return entry
}

function buildExif() {
  const description = Buffer.from('Fixture photo\0', 'latin1')
  const artist = Buffer.from('Fixture Author\0', 'latin1')
  const lat = Buffer.concat([u32le(1), u32le(1), u32le(2), u32le(1), u32le(3), u32le(1)])
  const lon = Buffer.concat([u32le(4), u32le(1), u32le(5), u32le(1), u32le(6), u32le(1)])

  const ifd0Start = 8
  const ifd0Count = 3
  const ifd0Size = 2 + ifd0Count * 12 + 4
  const descriptionAt = ifd0Start + ifd0Size
  const artistAt = descriptionAt + description.length
  const gpsAt = artistAt + artist.length
  const gpsCount = 4
  const gpsSize = 2 + gpsCount * 12 + 4
  const latAt = gpsAt + gpsSize
  const lonAt = latAt + lat.length

  const header = Buffer.concat([
    Buffer.from('II*\0', 'latin1'),
    u32le(ifd0Start),
  ])
  const ifd0 = Buffer.concat([
    u16le(ifd0Count),
    ifdEntry(0x010e, 2, description.length, u32le(descriptionAt)),
    ifdEntry(0x013b, 2, artist.length, u32le(artistAt)),
    ifdEntry(0x8825, 4, 1, u32le(gpsAt)),
    u32le(0),
  ])
  const gps = Buffer.concat([
    u16le(gpsCount),
    ifdEntry(0x0001, 2, 2, Buffer.from('N\0\0\0', 'latin1')),
    ifdEntry(0x0002, 5, 3, u32le(latAt)),
    ifdEntry(0x0003, 2, 2, Buffer.from('W\0\0\0', 'latin1')),
    ifdEntry(0x0004, 5, 3, u32le(lonAt)),
    u32le(0),
  ])
  return Buffer.concat([header, ifd0, description, artist, gps, lat, lon])
}

function app1(payload) {
  const length = payload.length + 2
  return Buffer.concat([Buffer.from([0xff, 0xe1, length >> 8, length & 0xff]), payload])
}

function com(text) {
  const body = Buffer.from(text, 'utf8')
  const length = body.length + 2
  return Buffer.concat([Buffer.from([0xff, 0xfe, length >> 8, length & 0xff]), body])
}

function paintPhoto() {
  const width = 480
  const height = 320
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const stripe = y > 240
      data[i] = stripe ? 28 : 244
      data[i + 1] = stripe ? 24 : 239
      data[i + 2] = stripe ? 20 : 230
      data[i + 3] = 255
      if (x >= 40 && x < 200 && y >= 40 && y < 200) {
        data[i] = 156
        data[i + 1] = 46
        data[i + 2] = 26
      }
    }
  }
  return { data, width, height }
}

export function buildJpegFixture() {
  const painted = paintPhoto()
  const encoded = jpeg.encode(painted, 90)
  const image = Buffer.from(encoded.data)
  if (image[0] !== 0xff || image[1] !== 0xd8) {
    throw new Error('jpeg-js did not write a JPEG')
  }
  const exif = app1(Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), buildExif()]))
  const xmpXml = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/">
   <dc:creator><rdf:Seq><rdf:li>Fixture Author</rdf:li></rdf:Seq></dc:creator>
   <dc:description><rdf:Alt><rdf:li>Fixture photo note</rdf:li></rdf:Alt></dc:description>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>`
  const xmp = app1(Buffer.concat([
    Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'),
    Buffer.from(xmpXml, 'utf8'),
  ]))
  const comment = com('Fixture comment')
  const trailing = Buffer.from('\nFIXTURE-TRAILING-NOT-IMAGE', 'utf8')
  return Buffer.concat([image.subarray(0, 2), exif, xmp, comment, image.subarray(2), trailing])
}

export function pdfWithHiddenScript() {
  const inner = new TextEncoder().encode('<< /S /JavaScript /JS (packed) >>')
  const compressed = Buffer.from(deflate(inner))
  const parts = [
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length '),
    Buffer.from(String(compressed.length)),
    Buffer.from(' /Filter /FlateDecode >>\nstream\n'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]
  return Buffer.concat(parts)
}

export function pdfWithScriptInsideImageStream() {
  const body = Buffer.from('/JavaScript should not count inside this stream')
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length '),
    Buffer.from(String(body.length)),
    Buffer.from(' /Filter /DCTDecode /Subtype /Image >>\nstream\n'),
    body,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
}

export { SCRIPT }
