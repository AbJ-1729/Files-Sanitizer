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
  httpHref,
  notCleanedLine,
  textProblem,
  verifyGif,
  verifyJpeg,
  verifyPdf,
  verifyPng,
  verifyWebp,
} from './report.js'
import { sanitizeJpeg } from './sanitize-jpeg.js'
import { sanitizePdf } from './sanitize-pdf.js'
import { previewPdf } from './preview-pdf.js'
import { allowFileDrag, fileFromDrop } from './drop-file.js'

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
const progress = document.querySelector('#progress')
const progressBar = document.querySelector('#progress-bar')

let generation = 0
let current = null
let progressShown = 0
let pdfSession = null
const previewUrls = []

function setProgress(fraction) {
  const next = Math.max(0, Math.min(1, fraction))
  const value = Math.max(progressShown, next)
  progressShown = value
  progress.hidden = false
  progressBar.style.width = `${value * 100}%`
  progress.setAttribute('aria-valuenow', String(Math.round(value * 100)))
}

function resetProgress() {
  progressShown = 0
  progress.hidden = false
  progressBar.style.width = '0%'
  progress.setAttribute('aria-valuenow', '0')
}

function hideProgress() {
  progress.hidden = true
  progressBar.style.width = '0%'
  progress.setAttribute('aria-valuenow', '0')
  progressShown = 0
}

function readFileBytes(file, onFraction) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onprogress = (event) => {
      if (typeof onFraction !== 'function' || !event.lengthComputable || event.total <= 0) return
      onFraction(event.loaded / event.total)
    }
    reader.onload = () => resolve(new Uint8Array(reader.result))
    reader.onerror = () => reject(reader.error || new Error('This file could not be read.'))
    reader.readAsArrayBuffer(file)
  })
}

function setStatus(text) {
  status.textContent = text
}

function releasePreviews() {
  for (const url of previewUrls) URL.revokeObjectURL(url)
  previewUrls.length = 0
  preview.replaceChildren()
  const session = pdfSession
  pdfSession = null
  session?.close()
}

function renderItems(list, items) {
  list.replaceChildren()
  for (const entry of items) {
    const li = document.createElement('li')
    li.className = `item ${entry.tone || 'removed'}`
    li.textContent = entry.line || entry.title || ''
    if (entry.hint) li.title = entry.hint
    const href = httpHref(entry.href)
    if (href) {
      const anchor = document.createElement('a')
      anchor.href = href
      anchor.target = '_blank'
      anchor.rel = 'noopener'
      anchor.textContent = href
      li.append(anchor)
    }
    list.append(li)
  }
}

function showPreview(urls, captions = []) {
  preview.replaceChildren()
  urls.forEach((url, index) => {
    if (captions[index]) {
      const caption = document.createElement('p')
      caption.className = 'ground'
      caption.textContent = captions[index]
      preview.append(caption)
    }
    const image = document.createElement('img')
    image.src = url
    image.alt = captions[index] || (urls.length === 1 ? 'Cleaned page' : `Cleaned page ${index + 1}`)
    preview.append(image)
  })
}

function showPdfPages(session) {
  pdfSession = session
  const image = document.createElement('img')
  image.alt = 'Cleaned page'
  const nav = document.createElement('div')
  nav.className = 'page-nav'
  const prev = document.createElement('button')
  prev.type = 'button'
  prev.textContent = 'Previous'
  const label = document.createElement('span')
  const next = document.createElement('button')
  next.type = 'button'
  next.textContent = 'Next'
  nav.append(prev, label, next)
  nav.hidden = session.count < 2
  preview.replaceChildren(nav, image)

  let index = 1
  async function go(nextIndex) {
    if (pdfSession !== session) return
    if (nextIndex < 1 || nextIndex > session.count) return
    index = nextIndex
    label.textContent = `Page ${index} of ${session.count}`
    prev.disabled = true
    next.disabled = true
    const request = index
    const url = await session.page(request)
    if (pdfSession !== session || request !== index || !url) return
    image.src = url
    image.alt = `Cleaned page ${request}`
    prev.disabled = index <= 1
    next.disabled = index >= session.count
  }

  prev.addEventListener('click', () => {
    go(index - 1)
  })
  next.addEventListener('click', () => {
    go(index + 1)
  })
  return go(1)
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

function originalName(file) {
  const name = String(file?.name || 'document').replace(/[\\/]/g, '').trim()
  return name.slice(0, 120) || 'document'
}

function offerDownload(bytes, name, mime, file) {
  current = { bytes, name, mime: mime || 'application/octet-stream', file }
  download.hidden = false
  download.disabled = false
  download.textContent = `Download ${name}`
}

function reasonFor(error, id) {
  const text = `${error?.name || ''} ${error?.message || ''}`
  if (error?.code === 'tab' || error?.name === 'RangeError' || /memory|allocation|array buffer/i.test(text)) {
    return 'the file is too big for this tab'
  }
  switch (error?.code) {
    case 'password': return 'this PDF needs a password'
    case 'decode': return 'the picture would not decode'
    case 'size': return 'the file is too large'
    case 'unreadable': return 'a compressed section could not be read'
    case 'action': return 'a dangerous action could not be removed'
    case 'image': return 'an unsafe image could not be removed'
    case 'ocg': return 'the print page differs from the screen'
    case 'redact': return 'a redaction mark sits over text'
    case 'jpeg': return 'a JPEG in the PDF could not be rebuilt'
    case 'empty': return 'this PDF has no pages'
    case 'animated': return 'an animated PNG would drop frames'
    case 'parse': return 'the file could not be rebuilt'
    default:
      if (id && REFUSALS[id.kind]) return id.label
      return 'the file could not be rebuilt'
  }
}

function showUncleaned(file, bytes, reason) {
  summary.textContent = file?.name || ''
  result.hidden = false
  previewCol.hidden = true
  renderItems(report, [{ tone: 'bad', line: notCleanedLine(reason) }])
  offerDownload(bytes, originalName(file), file?.type, file)
  setStatus('Ready.')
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
  download.hidden = false
  download.disabled = false
  download.textContent = `Download ${originalName(file)}`
  const started = performance.now()

  if (!file) return
  if (file.size < 4) {
    let tiny = new Uint8Array()
    try {
      tiny = new Uint8Array(await file.arrayBuffer())
    } catch {
      tiny = new Uint8Array()
    }
    showUncleaned(file, tiny, 'the file is too small')
    return
  }

  resetProgress()
  let lastPaint = 0
  const span = (start, end) => async (fraction = 1) => {
    const clamped = Math.max(0, Math.min(1, fraction))
    setProgress(start + (end - start) * clamped)
    const now = performance.now()
    if (clamped >= 1 || now - lastPaint >= 48) {
      lastPaint = now
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }

  try {
    setStatus(file.name)
    let bytes
    try {
      bytes = await readFileBytes(file, (fraction) => {
        setProgress(fraction * 0.08)
      })
    } catch (error) {
      showUncleaned(file, null, reasonFor(error))
      return
    }
    if (token !== generation) return
    await span(0, 0.08)(1)

    const id = identify(bytes)
    if (REFUSALS[id.kind]) {
      showUncleaned(file, bytes, id.label)
      return
    }

    let findings = []
    let cleaned = null
    let mime = 'application/octet-stream'
    let ext = 'bin'
    let checkFrom = 0.85
    try {
      if (id.kind === 'pdf') {
        findings = describePdf(inspectPdf(bytes), file.name)
        await span(0.08, 0.16)(1)
        if (token !== generation) return
        setStatus('Building the PDF')
        cleaned = await sanitizePdf(bytes, span(0.16, 0.62))
        const viewed = await previewPdf(cleaned.bytes, span(0.62, 0.92))
        if (token !== generation) {
          viewed.close()
          return
        }
        await showPdfPages(viewed)
        for (const note of cleaned.notes || []) findings.push({ tone: 'removed', line: note })
        if (cleaned.removedInvoice) findings.push({ tone: 'removed', line: 'Removed embedded invoice' })
        if (cleaned.droppedJpx) findings.push({ tone: 'removed', line: 'Removed JPEG 2000 image' })
        if (cleaned.droppedPs) findings.push({ tone: 'removed', line: 'Removed PostScript image' })
        const second = inspectPdf(cleaned.bytes)
        for (const line of textProblem({
          preview: viewed.text,
          literals: second.literals,
          invisible: second.invisible,
          outside: viewed.outside,
          bidi: viewed.bidi || second.bidi,
        })) {
          findings.push({ tone: 'bad', line })
        }
        mime = 'application/pdf'
        ext = 'pdf'
        checkFrom = 0.92
      } else if (id.kind === 'jpeg') {
        findings = describeJpeg(inspectJpeg(bytes), file.name)
        await span(0.08, 0.2)(1)
        if (token !== generation) return
        setStatus('Re-encoding the JPEG')
        cleaned = await sanitizeJpeg(bytes)
        await span(0.2, 0.85)(1)
        showPreview(cleaned.previewUrls.map(remember))
        mime = 'image/jpeg'
        ext = 'jpg'
      } else if (id.kind === 'png') {
        const info = inspectPng(bytes)
        if (info.animated) {
          throw Object.assign(new Error('An animated PNG would drop frames.'), { code: 'animated' })
        }
        findings = describePng(info)
        await span(0.08, 0.2)(1)
        if (token !== generation) return
        setStatus('Re-encoding the PNG')
        cleaned = await pixelsToPng(bytes, 'image/png', { grounds: true })
        await span(0.2, 0.85)(1)
        showPreview(cleaned.previewUrls.map(remember), cleaned.grounds)
        mime = 'image/png'
        ext = 'png'
      } else if (id.kind === 'gif') {
        setStatus('Rewriting the GIF')
        cleaned = await sanitizeGif(bytes)
        await span(0.08, 0.85)(1)
        findings = describeGif(cleaned.report)
        const url = URL.createObjectURL(new Blob([cleaned.bytes], { type: 'image/gif' }))
        showPreview([remember(url)])
        mime = 'image/gif'
        ext = 'gif'
      } else if (id.kind === 'webp') {
        setStatus('Rewriting the WebP')
        cleaned = await sanitizeWebp(bytes)
        await span(0.08, 0.85)(1)
        findings = describeWebp(cleaned.report)
        showPreview(cleaned.previewUrls.map(remember), cleaned.grounds)
        mime = 'image/webp'
        ext = 'webp'
      } else if (id.kind === 'avif' || id.kind === 'heic') {
        findings = [{ tone: 'removed', line: `Removed ${id.label} container` }]
        setStatus('Writing a PNG of the picture')
        cleaned = await pixelsToPng(bytes, id.kind === 'avif' ? 'image/avif' : 'image/heic', { grounds: true })
        await span(0.08, 0.85)(1)
        showPreview(cleaned.previewUrls.map(remember), cleaned.grounds)
        mime = 'image/png'
        ext = 'png'
      } else if (id.kind === 'bmp') {
        findings = describeBmp()
        setStatus('Writing a PNG of the bitmap')
        cleaned = await pixelsToPng(bytes, 'image/bmp')
        await span(0.08, 0.85)(1)
        showPreview(cleaned.previewUrls.map(remember))
        mime = 'image/png'
        ext = 'png'
      } else {
        throw Object.assign(new Error(REFUSALS.unknown), { code: 'refuse' })
      }
    } catch (error) {
      if (token !== generation) return
      showUncleaned(file, bytes, reasonFor(error, id))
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
        : id.kind === 'png' || id.kind === 'bmp' || id.kind === 'avif' || id.kind === 'heic'
          ? verifyPng(cleaned.bytes)
          : id.kind === 'gif'
            ? verifyGif(cleaned.bytes)
            : verifyWebp(cleaned.bytes)
    await span(checkFrom, 1)(1)
    summary.textContent = `${file.name} · ${formatBytes(file.size)}`
    result.hidden = false
    const seconds = ((performance.now() - started) / 1000).toFixed(1)
    if (!cleaned?.bytes?.length) {
      findings.push({ tone: 'bad', line: notCleanedLine('the file could not be rebuilt') })
      renderItems(report, findings)
      offerDownload(bytes, originalName(file), file.type, file)
      setStatus('Ready.')
      return
    }
    const leftovers = verification.checks
      .filter((entry) => !entry.pass)
      .map((entry) => ({ tone: 'bad', line: entry.label, hint: '' }))
    renderItems(report, findings.concat(leftovers))

    const name = downloadName(file.name, ext)
    offerDownload(cleaned.bytes, name, mime, file)
    summary.textContent = `${file.name} · ${formatBytes(file.size)} → ${formatBytes(cleaned.bytes.length)} · ${seconds}s`
    setStatus('Ready.')
  } finally {
    if (token === generation) hideProgress()
  }
}

async function saveCurrent() {
  if (!current) return
  let bytes = current.bytes
  if ((!bytes || !bytes.length) && current.file) {
    try {
      bytes = new Uint8Array(await current.file.arrayBuffer())
    } catch {
      return
    }
  }
  if (!bytes) return
  const blob = new Blob([bytes], { type: current.mime })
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

let dragDepth = 0

document.addEventListener('dragenter', allowFileDrag)
document.addEventListener('dragover', allowFileDrag)
document.addEventListener('drop', (event) => {
  event.preventDefault()
})

drop.addEventListener('dragenter', (event) => {
  allowFileDrag(event)
  dragDepth += 1
  drop.classList.add('hot')
})
drop.addEventListener('dragover', allowFileDrag)
drop.addEventListener('dragleave', (event) => {
  event.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) drop.classList.remove('hot')
})
drop.addEventListener('drop', (event) => {
  dragDepth = 0
  drop.classList.remove('hot')
  const file = fileFromDrop(event)
  if (file) handleFile(file)
})
drop.addEventListener('click', () => fileInput.click())
drop.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  fileInput.click()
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

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {})
  })
}
