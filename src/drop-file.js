export function allowFileDrag(event) {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

export function fileFromDrop(event) {
  event.preventDefault()
  const transfer = event.dataTransfer
  if (!transfer) return null
  const files = transfer.files
  if (files && files.length) return files[0]
  const items = transfer.items
  if (!items || !items.length) return null
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    if (item && item.kind === 'file' && typeof item.getAsFile === 'function') {
      const file = item.getAsFile()
      if (file) return file
    }
  }
  return null
}
