import { assertPictureSize } from './limits.js'
import { u32le } from './bin.js'

function declaredSize(bytes, mime) {
  if (mime === 'image/png' && bytes.length >= 24 && bytes[0] === 137) {
    return {
      width: (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19],
      height: (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23],
    }
  }
  if (mime === 'image/bmp' && bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width = u32le(bytes, 18)
    const height = u32le(bytes, 22)
    return { width, height: height > 0x7fffffff ? (0x100000000 - height) : height }
  }
  return null
}

function blobFromCanvas(canvas, type) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((value) => {
      if (value) resolve(value)
      else reject(new Error('This picture could not be written. There is no download.'))
    }, type)
  })
}

function paint(bitmap, fill) {
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')
  if (fill) {
    context.fillStyle = fill
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context.drawImage(bitmap, 0, 0)
  return canvas
}

export async function pixelsToPng(bytes, mime, options = {}) {
  const declared = declaredSize(bytes, mime)
  if (declared) assertPictureSize(declared.width, declared.height)
  const blob = new Blob([bytes], { type: mime })
  let bitmap
  try {
    bitmap = await createImageBitmap(blob)
  } catch (error) {
    const text = `${error?.name || ''} ${error?.message || ''}`
    if (error?.name === 'RangeError' || /memory|allocation/i.test(text)) {
      const tooBig = new Error('This file is too big for this browser tab. It was not uploaded.')
      tooBig.code = 'tab'
      throw tooBig
    }
    const failed = new Error('This picture could not be decoded. There is no download.')
    failed.code = 'decode'
    throw failed
  }
  assertPictureSize(bitmap.width, bitmap.height)
  const pngCanvas = paint(bitmap, null)
  const outBlob = await blobFromCanvas(pngCanvas, 'image/png')
  const previewUrls = []
  const grounds = []
  if (options.grounds) {
    const white = await blobFromCanvas(paint(bitmap, '#ffffff'), 'image/png')
    const black = await blobFromCanvas(paint(bitmap, '#000000'), 'image/png')
    previewUrls.push(URL.createObjectURL(white), URL.createObjectURL(black))
    grounds.push('On white', 'On black')
  } else {
    previewUrls.push(URL.createObjectURL(outBlob))
  }
  const width = bitmap.width
  const height = bitmap.height
  bitmap.close()
  return {
    bytes: new Uint8Array(await outBlob.arrayBuffer()),
    previewUrls,
    grounds,
    width,
    height,
  }
}
