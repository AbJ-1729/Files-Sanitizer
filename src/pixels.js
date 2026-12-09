export async function pixelsToPng(bytes, mime) {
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
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  const outBlob = await new Promise((resolve, reject) => {
    canvas.toBlob((value) => {
      if (value) resolve(value)
      else reject(new Error('This picture could not be written. There is no download.'))
    }, 'image/png')
  })
  return {
    bytes: new Uint8Array(await outBlob.arrayBuffer()),
    previewUrls: [URL.createObjectURL(outBlob)],
    width: canvas.width,
    height: canvas.height,
  }
}
