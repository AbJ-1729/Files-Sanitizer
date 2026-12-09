import { assertPictureSize, MAX_PIXELS } from './limits.js'

function u16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function readSubBlocks(bytes, offset) {
  const parts = []
  let i = offset
  while (i < bytes.length) {
    const size = bytes[i]
    i += 1
    if (size === 0) return { next: i, data: concatParts(parts) }
    if (i + size > bytes.length) {
      const error = new Error('This GIF is truncated. There is no download.')
      error.code = 'parse'
      throw error
    }
    parts.push(bytes.subarray(i, i + size))
    i += size
  }
  const error = new Error('This GIF is truncated. There is no download.')
  error.code = 'parse'
  throw error
}

function concatParts(parts) {
  let size = 0
  for (const part of parts) size += part.length
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function lzwDecode(minCodeSize, data) {
  const clear = 1 << minCodeSize
  const eoi = clear + 1
  let codeSize = minCodeSize + 1
  let next = eoi + 1
  let dict = []
  const reset = () => {
    dict = new Array(4096)
    for (let i = 0; i < clear; i++) dict[i] = [i]
    codeSize = minCodeSize + 1
    next = eoi + 1
  }
  reset()
  let bit = 0
  const read = () => {
    let code = 0
    for (let i = 0; i < codeSize; i++) {
      const byte = data[bit >> 3] || 0
      if ((byte >> (bit & 7)) & 1) code |= 1 << i
      bit += 1
    }
    return code
  }
  const out = []
  let prev = null
  while (bit >> 3 < data.length + 4) {
    const code = read()
    if (code === clear) {
      reset()
      prev = null
      continue
    }
    if (code === eoi) break
    let entry
    if (dict[code]) entry = dict[code]
    else if (code === next && prev) entry = prev.concat(prev[0])
    else break
    for (let i = 0; i < entry.length; i++) out.push(entry[i])
    if (prev && next < 4096) {
      dict[next] = prev.concat(entry[0])
      next += 1
      if (next === (1 << codeSize) && codeSize < 12) codeSize += 1
    }
    prev = entry
  }
  return out
}

function lzwEncode(minCodeSize, indexes) {
  const clear = 1 << minCodeSize
  const eoi = clear + 1
  let codeSize = minCodeSize + 1
  let next = eoi + 1
  const dict = new Map()
  const reset = () => {
    dict.clear()
    for (let i = 0; i < clear; i++) dict.set(String(i), i)
    codeSize = minCodeSize + 1
    next = eoi + 1
  }
  const bits = []
  const write = (code) => {
    for (let i = 0; i < codeSize; i++) bits.push((code >> i) & 1)
  }
  reset()
  write(clear)
  let w = indexes.length ? String(indexes[0]) : ''
  for (let i = 1; i < indexes.length; i++) {
    const key = `${w},${indexes[i]}`
    if (dict.has(key)) {
      w = key
      continue
    }
    write(dict.get(w))
    if (next < 4096) {
      dict.set(key, next)
      next += 1
      if (next === (1 << codeSize) && codeSize < 12) codeSize += 1
    } else {
      write(clear)
      reset()
    }
    w = String(indexes[i])
  }
  if (w !== '') write(dict.get(w))
  write(eoi)
  const out = []
  let acc = 0
  let n = 0
  for (const bit of bits) {
    if (bit) acc |= 1 << n
    n += 1
    if (n === 8) {
      out.push(acc)
      acc = 0
      n = 0
    }
  }
  if (n) out.push(acc)
  return Uint8Array.from(out)
}

function colorKey(r, g, b) {
  return (r << 16) | (g << 8) | b
}

function buildPalette(frames, width, height) {
  const exact = new Map()
  let transparent = false
  for (const frame of frames) {
    const px = frame.rgba
    for (let i = 0; i < width * height; i++) {
      const a = px[i * 4 + 3]
      if (a < 128) {
        transparent = true
        continue
      }
      const key = colorKey(px[i * 4], px[i * 4 + 1], px[i * 4 + 2])
      if (!exact.has(key) && exact.size < 256) exact.set(key, exact.size)
    }
  }
  if (exact.size + (transparent ? 1 : 0) <= 256 && exact.size > 0) {
    const colors = new Array(exact.size)
    for (const [key, index] of exact) {
      colors[index] = [(key >> 16) & 255, (key >> 8) & 255, key & 255]
    }
    return { colors, transparent, map: exact, cube: false }
  }
  const colors = []
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) colors.push([Math.round(r * 51), Math.round(g * 51), Math.round(b * 51)])
    }
  }
  return { colors, transparent, map: null, cube: true }
}

function nearest(colors, r, g, b) {
  let best = 0
  let score = 1e9
  const step = Math.max(1, Math.floor(colors.length / 32))
  for (let i = 0; i < colors.length; i += step) {
    const c = colors[i]
    const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2
    if (d < score) {
      score = d
      best = i
    }
  }
  const start = Math.max(0, best - step)
  const end = Math.min(colors.length, best + step)
  for (let i = start; i < end; i++) {
    const c = colors[i]
    const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2
    if (d < score) {
      score = d
      best = i
    }
  }
  return best
}

function indexFrame(frame, width, height, palette) {
  const out = new Uint8Array(width * height)
  const transparentIndex = palette.transparent ? palette.colors.length : -1
  for (let i = 0; i < width * height; i++) {
    const r = frame.rgba[i * 4]
    const g = frame.rgba[i * 4 + 1]
    const b = frame.rgba[i * 4 + 2]
    const a = frame.rgba[i * 4 + 3]
    if (a < 128 && transparentIndex >= 0) {
      out[i] = transparentIndex
      continue
    }
    if (!palette.cube) {
      const found = palette.map.get(colorKey(r, g, b))
      out[i] = found === undefined ? 0 : found
    } else out[i] = nearest(palette.colors, r, g, b)
  }
  return out
}

function subBlocks(data) {
  const parts = []
  let i = 0
  while (i < data.length) {
    const size = Math.min(255, data.length - i)
    const block = new Uint8Array(size + 1)
    block[0] = size
    block.set(data.subarray(i, i + size), 1)
    parts.push(block)
    i += size
  }
  parts.push(new Uint8Array([0]))
  return parts
}

export function decodeGif(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const width = u16(bytes, 6)
  const height = u16(bytes, 8)
  assertPictureSize(width, height)
  const packed = bytes[10]
  const gctFlag = packed & 0x80
  const gctSize = gctFlag ? 1 << ((packed & 7) + 1) : 0
  const gct = []
  let i = 13
  for (let c = 0; c < gctSize; c++) {
    gct.push([bytes[i], bytes[i + 1], bytes[i + 2]])
    i += 3
  }
  const canvas = new Uint8ClampedArray(width * height * 4)
  const frames = []
  let delayMs = 0
  let transparent = -1
  let disposal = 0
  while (i < bytes.length) {
    const marker = bytes[i]
    if (marker === 0x3b) break
    if (marker === 0x21 && bytes[i + 1] === 0xf9) {
      delayMs = u16(bytes, i + 4) * 10
      const flags = bytes[i + 3]
      disposal = (flags >> 2) & 7
      transparent = flags & 1 ? bytes[i + 6] : -1
      i += 8
      continue
    }
    if (marker === 0x21) {
      const sub = readSubBlocks(bytes, i + 2)
      i = sub.next
      continue
    }
    if (marker !== 0x2c) break
    const left = u16(bytes, i + 1)
    const top = u16(bytes, i + 3)
    const fw = u16(bytes, i + 5)
    const fh = u16(bytes, i + 7)
    const local = bytes[i + 9]
    i += 10
    let palette = gct
    if (local & 0x80) {
      const count = 1 << ((local & 7) + 1)
      palette = []
      for (let c = 0; c < count; c++) {
        palette.push([bytes[i], bytes[i + 1], bytes[i + 2]])
        i += 3
      }
    }
    const minCode = bytes[i]
    const sub = readSubBlocks(bytes, i + 1)
    const indexes = lzwDecode(minCode, sub.data)
    const snapshot = disposal === 3 ? canvas.slice() : null
    let pixel = 0
    for (let y = 0; y < fh; y++) {
      for (let x = 0; x < fw; x++) {
        const color = indexes[pixel] ?? 0
        pixel += 1
        const dx = left + x
        const dy = top + y
        if (dx < 0 || dy < 0 || dx >= width || dy >= height) continue
        if (color === transparent) continue
        const rgb = palette[color] || [0, 0, 0]
        const at = (dy * width + dx) * 4
        canvas[at] = rgb[0]
        canvas[at + 1] = rgb[1]
        canvas[at + 2] = rgb[2]
        canvas[at + 3] = 255
      }
    }
    frames.push({ rgba: canvas.slice(), delayMs })
    if (disposal === 2) canvas.fill(0)
    else if (disposal === 3 && snapshot) canvas.set(snapshot)
    delayMs = 0
    transparent = -1
    disposal = 0
    i = sub.next
  }
  if (!frames.length) {
    const error = new Error('This GIF has no picture. There is no download.')
    error.code = 'parse'
    throw error
  }
  if (frames.length * width * height > MAX_PIXELS) {
    const error = new Error('This picture is too large. There is no download.')
    error.code = 'size'
    throw error
  }
  return { width, height, frames }
}

export function encodeGif(width, height, frames) {
  assertPictureSize(width, height)
  const palette = buildPalette(frames, width, height)
  const colorCount = palette.colors.length + (palette.transparent ? 1 : 0)
  let bits = 0
  while ((1 << bits) < Math.max(2, colorCount)) bits += 1
  const tableSize = 1 << bits
  const colors = palette.colors.slice()
  if (palette.transparent) colors.push([0, 0, 0])
  while (colors.length < tableSize) colors.push([0, 0, 0])
  const header = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    width & 255, (width >> 8) & 255,
    height & 255, (height >> 8) & 255,
    0x80 | ((bits - 1) & 7), 0, 0,
  ]
  for (const color of colors) header.push(color[0], color[1], color[2])
  const parts = [Uint8Array.from(header)]
  const minCode = Math.max(2, bits)
  frames.forEach((frame) => {
    const cs = Math.round(frame.delayMs / 10)
    const packed = palette.transparent ? 1 : 0
    const trans = palette.transparent ? palette.colors.length : 0
    parts.push(Uint8Array.from([0x21, 0xf9, 0x04, packed, cs & 255, (cs >> 8) & 255, trans, 0]))
    const indexes = indexFrame(frame, width, height, palette)
    const coded = lzwEncode(minCode, indexes)
    parts.push(Uint8Array.from([
      0x2c, 0, 0, 0, 0,
      width & 255, (width >> 8) & 255,
      height & 255, (height >> 8) & 255,
      0, minCode,
    ]))
    parts.push(...subBlocks(coded))
  })
  parts.push(new Uint8Array([0x3b]))
  return concatParts(parts)
}
