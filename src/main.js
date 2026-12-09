import '@fontsource/atkinson-hyperlegible/400.css'
import '@fontsource/atkinson-hyperlegible/700.css'
import './style.css'
import { inspectPdf } from './inspect-pdf.js'
import { inspectJpeg } from './inspect-jpeg.js'
import { inspectPng } from './png.js'
import { inspectGif, sanitizeGif } from './gif.js'
import { inspectWebp, sanitizeWebp } from './webp.js'
import { identify, REFUSALS } from './identify.js'
import { pixelsToPng } from './pixels.js'
import {
  describeBmp,
  describeGif,
  describeJpeg,
  describePdf,
  describePng,
  describeWebp,
  verifyGif,
  verifyJpeg,
  verifyPdf,
  verifyPng,
  verifyWebp,
} from './report.js'
import { sanitizeJpeg } from './sanitize-jpeg.js'
import { sanitizePdf } from './sanitize-pdf.js'
import { previewPdf } from './preview-pdf.js'

const fileInput = document.querySelector('#file')
const drop = document.querySelector('#drop')
const status = document.querySelector('#status')
const result = document.querySelector('#result')
const summary = document.querySelector('#summary')
const report = document.querySelector('#report')
const preview = document.querySelector('#preview')
const previewCol = document.querySelector('.preview-col')
const download = document.querySelector('#download')
const saved = document.querySelector('#saved')

let generation = 0
let current = null
const previewUrls = []

function setStatus(text) {
  status.textContent = text
}

function releasePreviews() {
  for (const url of previewUrls) URL.revokeObjectURL(url)
  previewUrls.length = 0
  preview.replaceChildren()
}

function renderItems(list, items) {
  list.replaceChildren()
  for (const entry of items) {
    const li = document.createElement('li')
    li.className = `item ${entry.tone || 'removed'}`
    li.textContent = entry.line || entry.title || ''
    if (entry.hint) li.title = entry.hint
    list.append(li)
  }
}

function showPreview(urls, text) {
  preview.replaceChildren()
  urls.forEach((url, index) => {
    const image = document.createElement('img')
    image.src = url
    image.alt = urls.length === 1 ? 'Cleaned page' : `Cleaned page ${index + 1}`
    preview.append(image)
  })
  if (text) {
    const block = document.createElement('p')
    block.id = 'page-text'
    block.textContent = text
    preview.append(block)
  }
}

function formatBytes(size) {
  if (size < 1024) return `${size} bytes`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function downloadName(name, ext) {
  const base = (name || 'document').replace(/\.[^.]+$/, '')
  const clean = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'document'
  return `${clean}-cleaned.${ext}`
}

function remember(url) {
  previewUrls.push(url)
  return url
}

async function handleFile(file) {
  const token = ++generation
  current = null
  releasePreviews()
  result.hidden = true
  saved.hidden = true
  download.disabled = true
  download.textContent = 'Download cleaned file'
  const started = performance.now()

  if (!file) return
  if (file.size < 4) {
    setStatus('That file is too small to rebuild.')
    return
  }

  setStatus(file.name)
  let bytes
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch (error) {
    showStop(file, tabMessage(error))
    return
  }
  if (token !== generation) return

  const id = identify(bytes)
  if (REFUSALS[id.kind]) {
    summary.textContent = `${file.name} · ${id.label}`
    result.hidden = false
    download.hidden = true
    previewCol.hidden = true
    renderItems(report, [{ tone: 'bad', line: `Refused: ${id.label}`, hint: REFUSALS[id.kind] }])
    setStatus('No download.')
    return
  }

  let findings = []
  let cleaned = null
  let pageText = ''
  let mime = 'application/octet-stream'
  let ext = 'bin'
  try {
    if (id.kind === 'pdf') {
      findings = describePdf(inspectPdf(bytes), file.name)
      setStatus('Building the PDF')
      cleaned = await sanitizePdf(bytes)
      const viewed = await previewPdf(cleaned.bytes)
      pageText = viewed.text
      showPreview(viewed.urls.map(remember), pageText)
      mime = 'application/pdf'
      ext = 'pdf'
    } else if (id.kind === 'jpeg') {
      findings = describeJpeg(inspectJpeg(bytes), file.name)
      setStatus('Re-encoding the JPEG')
      cleaned = await sanitizeJpeg(bytes)
      showPreview(cleaned.previewUrls.map(remember), '')
      mime = 'image/jpeg'
      ext = 'jpg'
    } else if (id.kind === 'png') {
      const info = inspectPng(bytes)
      if (info.animated) {
        throw Object.assign(new Error('This PNG is animated. A still image would drop frames, so there is no download.'), { code: 'refuse' })
      }
      findings = describePng(info)
      setStatus('Re-encoding the PNG')
      cleaned = await pixelsToPng(bytes, 'image/png')
      showPreview(cleaned.previewUrls.map(remember), '')
      mime = 'image/png'
      ext = 'png'
    } else if (id.kind === 'gif') {
      setStatus('Rewriting the GIF')
      cleaned = sanitizeGif(bytes)
      findings = describeGif(cleaned.report)
      const url = URL.createObjectURL(new Blob([cleaned.bytes], { type: 'image/gif' }))
      showPreview([remember(url)], '')
      mime = 'image/gif'
      ext = 'gif'
    } else if (id.kind === 'webp') {
      setStatus('Rewriting the WebP')
      cleaned = sanitizeWebp(bytes)
      findings = describeWebp(cleaned.report)
      const url = URL.createObjectURL(new Blob([cleaned.bytes], { type: 'image/webp' }))
      showPreview([remember(url)], '')
      mime = 'image/webp'
      ext = 'webp'
    } else if (id.kind === 'bmp') {
      findings = describeBmp()
      setStatus('Writing a PNG of the bitmap')
      cleaned = await pixelsToPng(bytes, 'image/bmp')
      showPreview(cleaned.previewUrls.map(remember), '')
      mime = 'image/png'
      ext = 'png'
    } else {
      throw Object.assign(new Error(REFUSALS.unknown), { code: 'refuse' })
    }
  } catch (error) {
    if (token !== generation) return
    summary.textContent = `${file.name} · ${id.label}`
    result.hidden = false
    download.hidden = true
    previewCol.hidden = true
    renderItems(report, [tabMessage(error)])
    setStatus('No download.')
    return
  }
  if (token !== generation) {
    releasePreviews()
    return
  }

  download.hidden = false
  previewCol.hidden = false
  const verification = id.kind === 'pdf'
    ? verifyPdf(cleaned.bytes, inspectPdf(bytes), bytes)
    : id.kind === 'jpeg'
      ? verifyJpeg(cleaned.bytes, inspectJpeg(bytes))
      : id.kind === 'png' || id.kind === 'bmp'
        ? verifyPng(cleaned.bytes)
        : id.kind === 'gif'
          ? verifyGif(cleaned.bytes)
          : verifyWebp(cleaned.bytes)
  summary.textContent = `${file.name} · ${formatBytes(file.size)}`
  result.hidden = false
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  if (!cleaned?.bytes?.length) {
    findings.push({ tone: 'bad', line: 'No cleaned file', hint: '' })
    renderItems(report, findings)
    download.disabled = true
    setStatus('No download.')
    return
  }
  const leftovers = verification.checks
    .filter((entry) => !entry.pass)
    .map((entry) => ({ tone: 'bad', line: entry.label, hint: '' }))
  renderItems(report, findings.concat(leftovers))

  const name = downloadName(file.name, ext)
  current = {
    bytes: cleaned.bytes,
    name,
    mime,
  }
  download.disabled = false
  download.textContent = `Download ${name}`
  summary.textContent = `${file.name} · ${formatBytes(file.size)} → ${formatBytes(cleaned.bytes.length)} · ${seconds}s`
  setStatus('Ready.')
}

function saveCurrent() {
  if (!current) return
  const blob = new Blob([current.bytes], { type: current.mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = current.name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
  saved.hidden = false
  saved.textContent = `Downloaded ${current.name}.`
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0]
  handleFile(file)
  fileInput.value = ''
})

drop.addEventListener('dragover', (event) => {
  event.preventDefault()
  drop.classList.add('hot')
})
drop.addEventListener('dragleave', () => drop.classList.remove('hot'))
drop.addEventListener('drop', (event) => {
  event.preventDefault()
  drop.classList.remove('hot')
  const file = event.dataTransfer?.files?.[0]
  if (file) handleFile(file)
})

download.addEventListener('click', saveCurrent)

async function loadSample(path, name, type) {
  setStatus(`Loading ${name}`)
  const response = await fetch(path)
  if (!response.ok) {
    setStatus('The sample file is missing. Run npm run fixtures.')
    return
  }
  const blob = await response.blob()
  await handleFile(new File([blob], name, { type }))
}

document.querySelector('#sample-pdf').addEventListener('click', () => {
  loadSample('./fixtures/quarterly-note.pdf', 'quarterly-note.pdf', 'application/pdf')
})
document.querySelector('#sample-jpeg').addEventListener('click', () => {
  loadSample('./fixtures/noted-photo.jpg', 'noted-photo.jpg', 'image/jpeg')
})

function tabMessage(error) {
  const text = `${error?.name || ''} ${error?.message || ''}`
  if (error?.code === 'tab' || error?.name === 'RangeError' || /memory|allocation|array buffer/i.test(text)) {
    return { tone: 'bad', line: 'This file is too big for this browser tab. It was not uploaded.', hint: '' }
  }
  return { tone: 'bad', line: 'No cleaned file', hint: error?.message || 'This file could not be rebuilt.' }
}

function showStop(file, entry) {
  summary.textContent = file?.name || ''
  result.hidden = false
  download.hidden = true
  previewCol.hidden = true
  renderItems(report, [entry])
  setStatus('No download.')
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {})
  })
}
