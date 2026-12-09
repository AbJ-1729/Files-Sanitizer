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

export async function previewPdf(input, onProgress) {
  const data = new Uint8Array(input)
  const task = getDocument({ data, isEvalSupported: false })
  const pdf = await task.promise
  const urls = []
  const lines = []
  try {
    const count = pdf.numPages
    for (let index = 1; index <= count; index++) {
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
      urls.push(URL.createObjectURL(blob))
      const content = await page.getTextContent()
      let text = ''
      for (const item of content.items) {
        text += item.str || ''
        if (item.hasEOL) text += '\n'
      }
      lines.push(text.trim())
      page.cleanup?.()
      if (typeof onProgress === 'function') await onProgress(index / count)
    }
  } finally {
    try {
      await task.destroy?.()
    } catch {
      /* preview already has its pixels and text */
    }
  }
  return { urls, text: lines.filter(Boolean).join('\n\n') }
}
