const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function dosTime() {
  const date = new Date()
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

export function createZip(entries) {
  const encoder = new TextEncoder()
  const stamp = dosTime()
  const files = entries.map((entry) => ({
    name: encoder.encode(entry.name),
    bytes: entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data),
  }))

  const localParts = []
  let offset = 0
  for (const file of files) {
    file.crc = crc32(file.bytes)
    file.offset = offset
    const header = new Uint8Array(30 + file.name.length)
    const view = new DataView(header.buffer)
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, 0x0800, true)
    view.setUint16(8, 0, true)
    view.setUint16(10, stamp.time, true)
    view.setUint16(12, stamp.date, true)
    view.setUint32(14, file.crc, true)
    view.setUint32(18, file.bytes.length, true)
    view.setUint32(22, file.bytes.length, true)
    view.setUint16(26, file.name.length, true)
    view.setUint16(28, 0, true)
    header.set(file.name, 30)
    localParts.push(header, file.bytes)
    offset += header.length + file.bytes.length
  }

  const centralOffset = offset
  const centralParts = []
  for (const file of files) {
    const header = new Uint8Array(46 + file.name.length)
    const view = new DataView(header.buffer)
    view.setUint32(0, 0x02014b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, 20, true)
    view.setUint16(8, 0x0800, true)
    view.setUint16(10, 0, true)
    view.setUint16(12, stamp.time, true)
    view.setUint16(14, stamp.date, true)
    view.setUint32(16, file.crc, true)
    view.setUint32(20, file.bytes.length, true)
    view.setUint32(24, file.bytes.length, true)
    view.setUint16(28, file.name.length, true)
    view.setUint16(30, 0, true)
    view.setUint16(32, 0, true)
    view.setUint16(34, 0, true)
    view.setUint16(36, 0, true)
    view.setUint32(38, 0, true)
    view.setUint32(42, file.offset, true)
    header.set(file.name, 46)
    centralParts.push(header)
    offset += header.length
  }

  const centralSize = offset - centralOffset
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true)
  endView.setUint16(4, 0, true)
  endView.setUint16(6, 0, true)
  endView.setUint16(8, files.length, true)
  endView.setUint16(10, files.length, true)
  endView.setUint32(12, centralSize, true)
  endView.setUint32(16, centralOffset, true)
  endView.setUint16(20, 0, true)

  return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' })
}
