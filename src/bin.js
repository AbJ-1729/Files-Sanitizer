export function ascii(bytes, start, length) {
  let text = ''
  const end = Math.min(bytes.length, start + length)
  for (let i = start; i < end; i++) text += String.fromCharCode(bytes[i])
  return text
}

export function concat(parts) {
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

export function u32le(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

export function u32be(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

export function putU32le(value) {
  const out = new Uint8Array(4)
  out[0] = value & 255
  out[1] = (value >>> 8) & 255
  out[2] = (value >>> 16) & 255
  out[3] = (value >>> 24) & 255
  return out
}
