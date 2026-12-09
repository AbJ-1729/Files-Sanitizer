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

  try {
    if (pdf.numPages > 0) await page(1)
    if (typeof onProgress === 'function') await onProgress(1)
  } catch (error) {
    close()
    throw error
  }

  return { count: pdf.numPages, page, close }
}
