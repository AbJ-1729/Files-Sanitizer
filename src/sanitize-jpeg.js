import { inspectJpeg } from './inspect-jpeg.js'
import { assertPictureSize } from './limits.js'

export async function sanitizeJpeg(bytes) {
  try {
    const info = inspectJpeg(bytes)
    if (info.width && info.height) assertPictureSize(info.width, info.height)
  } catch (error) {
    if (error?.code === 'size') throw error
  }
  const blob = new Blob([bytes], { type: 'image/jpeg' })
  let bitmap
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  } catch (error) {
    const text = `${error?.name || ''} ${error?.message || ''}`
    if (error?.name === 'RangeError' || /memory|allocation/i.test(text)) {
      const refused = new Error('This file is too big for this browser tab. It was not uploaded.')
      refused.code = 'tab'
      throw refused
    }
    const refused = new Error('This JPEG could not be decoded. There is no download, and we are not calling it safe.')
    refused.code = 'decode'
    throw refused
  }

  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d', { alpha: false })
  context.drawImage(bitmap, 0, 0)
  bitmap.close()

  const outBlob = await new Promise((resolve, reject) => {
    canvas.toBlob((value) => {
      if (value) resolve(value)
      else reject(new Error('The picture could not be re-encoded.'))
    }, 'image/jpeg', 0.85)
  })
  const out = new Uint8Array(await outBlob.arrayBuffer())
  return {
    bytes: out,
    previewUrls: [URL.createObjectURL(outBlob)],
    width: canvas.width,
    height: canvas.height,
  }
}
