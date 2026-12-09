import { mkdir, writeFile } from 'node:fs/promises'
import { buildJpegFixture, buildPdfFixture } from './fixture-builders.js'

await mkdir('public/fixtures', { recursive: true })
const pdf = await buildPdfFixture()
const jpeg = buildJpegFixture()
await writeFile('public/fixtures/quarterly-note.pdf', pdf)
await writeFile('public/fixtures/noted-photo.jpg', jpeg)
console.log(`wrote quarterly-note.pdf (${pdf.length} bytes) and noted-photo.jpg (${jpeg.length} bytes)`)
