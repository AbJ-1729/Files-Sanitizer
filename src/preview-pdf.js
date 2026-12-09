import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
GlobalWorkerOptions.workerSrc = workerUrl

function canvasToPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('The preview could not be drawn.'))
    }, 'image/png')
  })
}

async function drawPage(pdf, index) {
  const page = await pdf.getPage(index)
  const base = page.getViewport({ scale: 1 })
  const scale = Math.min(1.35, 480 / Math.max(base.width, 1))
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  const context = canvas.getContext('2d', { alpha: false })
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvasContext: context, viewport }).promise
  const blob = await canvasToPng(canvas)
  page.cleanup?.()
  return URL.createObjectURL(blob)
}

export async function previewPdf(input, onProgress) {
  const data = new Uint8Array(input)
  const task = getDocument({ data, isEvalSupported: false })
  const pdf = await task.promise
  const cache = new Map()
  let closed = false

  async function page(index) {
    if (closed) return ''
    if (cache.has(index)) return cache.get(index)
    const url = await drawPage(pdf, index)
    if (closed) {
      URL.revokeObjectURL(url)
      return ''
    }
    cache.set(index, url)
    return url
  }

  function close() {
    if (closed) return
    closed = true
    for (const url of cache.values()) URL.revokeObjectURL(url)
    cache.clear()
    task.destroy?.().catch(() => {})
  }

  const bidiMark = /[\u202A-\u202E\u2066-\u2069]/
  let text = ''
  let outside = false
  let bidi = false
  try {
    const count = pdf.numPages
    for (let index = 1; index <= count; index++) {
      if (index === 1) await page(1)
      const pdfPage = await pdf.getPage(index)
      const view = pdfPage.getViewport({ scale: 1 })
      const content = await pdfPage.getTextContent()
      for (const item of content.items || []) {
        const str = item.str || ''
        text += str
        if (item.hasEOL) text += '\n'
        if (bidiMark.test(str)) bidi = true
        const x = item.transform?.[4] ?? 0
        const y = item.transform?.[5] ?? 0
        if (x < -2 || y < -2 || x > view.width + 2 || y > view.height + 2) outside = true
      }
      pdfPage.cleanup?.()
      if (typeof onProgress === 'function') await onProgress(index / count)
    }
    if (!count && typeof onProgress === 'function') await onProgress(1)
  } catch (error) {
    close()
    throw error
  }

  return { count: pdf.numPages, page, close, text, outside, bidi }
}
