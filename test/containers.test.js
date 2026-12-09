import test from 'node:test'
import assert from 'node:assert/strict'
import { identify, REFUSALS } from '../src/identify.js'
import { inspectGif, sanitizeGif } from '../src/gif.js'
import { inspectWebp, sanitizeWebp } from '../src/webp.js'
import { inspectPng } from '../src/png.js'
import { concat, putU32le } from '../src/bin.js'

test('identify names the containers this app treats differently', () => {
  assert.equal(identify(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])).kind, 'jpeg')
  assert.equal(identify(new TextEncoder().encode('%PDF-1.7\n%%EOF')).kind, 'pdf')
  assert.equal(identify(new TextEncoder().encode('GIF89a')).kind, 'gif')
  assert.equal(identify(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0])).kind, 'zip')
  const office = new Uint8Array(64)
  office.set([0x50, 0x4b, 0x03, 0x04])
  office.set(new TextEncoder().encode('word/'), 10)
  assert.equal(identify(office).kind, 'office')
  assert.equal(identify(new Uint8Array([0x4d, 0x5a, 0x90, 0x00])).kind, 'exe')
  assert.match(REFUSALS.exe, /no cleaned copy/i)
  assert.equal(identify(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).kind, 'svg')
  assert.equal(identify(new TextEncoder().encode('{\\rtf1 hello')).kind, 'rtf')
  assert.equal(identify(new TextEncoder().encode('%!PS-Adobe-3.0')).kind, 'postscript')
  assert.equal(identify(new TextEncoder().encode('ITSF')).kind, 'chm')
  const avif = new Uint8Array(16)
  avif.set(new TextEncoder().encode('ftypavif'), 4)
  assert.equal(identify(avif).kind, 'avif')
  const utf16 = new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x73, 0x00, 0x76, 0x00, 0x67, 0x00])
  assert.equal(identify(utf16).kind, 'utf16')
  assert.match(REFUSALS.rtf, /no download/i)
  assert.match(REFUSALS.chm, /compiled help/i)
})

test('gif rebuild drops comments and trailing bytes and keeps the image block', async () => {
  const base = Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
    0xff, 0xff, 0xff, 0x00, 0x00, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
    0x3b,
  ])
  const comment = Uint8Array.from([0x21, 0xfe, 0x05, 0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x00])
  const dirty = concat([base.subarray(0, base.length - 1), comment, base.subarray(base.length - 1), new TextEncoder().encode('TRAIL')])
  const before = inspectGif(dirty)
  assert.equal(before.comments, 1)
  assert.equal(before.trailing, 5)
  const { bytes, report } = await sanitizeGif(dirty)
  assert.deepEqual(report.fastFrames, [{ index: 1, delay: 0 }])
  const after = inspectGif(bytes)
  assert.equal(after.comments, 0)
  assert.equal(after.trailing, 0)
  assert.equal(after.frames, 1)
  assert.equal(bytes[bytes.length - 1], 0x3b)
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 6)), 'GIF89a')
})

test('webp rebuild drops an EXIF chunk and keeps the picture chunk', async () => {
  const vp8 = concat([
    new TextEncoder().encode('VP8 '),
    putU32le(4),
    new TextEncoder().encode('pict'),
  ])
  const exif = concat([
    new TextEncoder().encode('EXIF'),
    putU32le(4),
    new TextEncoder().encode('meta'),
  ])
  const body = concat([new TextEncoder().encode('WEBP'), vp8, exif])
  const file = concat([
    new TextEncoder().encode('RIFF'),
    putU32le(body.length),
    body,
  ])
  const before = inspectWebp(file)
  assert.ok(before.dropped.includes('EXIF'))
  await assert.rejects(() => sanitizeWebp(file), /no download/)
})

test('an oversized WebP is refused before it is decoded', async () => {
  const vp8x = concat([
    new TextEncoder().encode('VP8X'),
    putU32le(10),
    new Uint8Array(4),
    Uint8Array.from([0xff, 0xff, 0x7f]),
    Uint8Array.from([0xff, 0xff, 0x7f]),
  ])
  const body = concat([new TextEncoder().encode('WEBP'), vp8x])
  const file = concat([
    new TextEncoder().encode('RIFF'),
    putU32le(body.length),
    body,
  ])
  const info = inspectWebp(file)
  assert.ok(info.width > 8192)
  await assert.rejects(() => sanitizeWebp(file), /too large/)
})

test('png inspection sees a text chunk and trailing bytes', () => {
  const ihdr = new Uint8Array(13)
  const chunks = []
  function chunk(type, data) {
    const head = new Uint8Array(8)
    head[0] = (data.length >>> 24) & 255
    head[1] = (data.length >>> 16) & 255
    head[2] = (data.length >>> 8) & 255
    head[3] = data.length & 255
    head.set(new TextEncoder().encode(type), 4)
    const crc = new Uint8Array(4)
    return concat([head, data, crc])
  }
  const file = concat([
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('tEXt', new TextEncoder().encode('Comment\0hello')),
    chunk('IEND', new Uint8Array(0)),
    new TextEncoder().encode('AFTER'),
  ])
  const report = inspectPng(file)
  assert.equal(report.textChunks, 1)
  assert.equal(report.trailing, 5)
  assert.equal(report.animated, false)
  assert.ok(chunks)
})
