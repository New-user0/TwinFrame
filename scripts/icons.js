// Twinframe's two overlapping screens. Rebuild icons with node scripts/icons.js.
import { deflateSync, crc32 } from 'node:zlib'
import { writeFileSync } from 'node:fs'
const u32 = (n) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(name, data) {
  const b = Buffer.concat([Buffer.from(name), data])
  return Buffer.concat([u32(data.length), b, u32(crc32(b))])
}
const inside = (x, y, w, h, r) =>
  Math.hypot(Math.max(0, Math.abs(x) - w + r), Math.max(0, Math.abs(y) - h + r)) <= r
for (const size of [16, 32, 48, 128]) {
  const raw = Buffer.alloc(size * size * 4)
  const lines = []
  const ink = [18, 32, 39, 255],
    gold = [255, 202, 92, 255]
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = [0, 0, 0, 0]
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 4; j++) {
          const px = ((x + (i + 0.5) / 4) * 36) / size,
            py = ((y + (j + 0.5) / 4) * 36) / size
          const bezel =
            inside(px - 14, py - 13.5, 9.5, 8, 3) && !inside(px - 14, py - 13.5, 7.2, 5.7, 1)
          const play = px >= 19 && Math.abs(py - 21) <= (25.7 - px) * 0.65
          const col = !inside(px - 18, py - 18, 18, 18, 8)
            ? [0, 0, 0, 0]
            : (bezel || inside(px - 21.5, py - 21, 9.5, 8, 2)) && !play
              ? ink
              : gold
          col.forEach((n, k) => (a[k] += n / 16))
        }
      raw.set(a.map(Math.round), (y * size + x) * 4)
    }
    lines.push(Buffer.alloc(1), raw.subarray(y * size * 4, (y + 1) * size * 4))
  }
  if (size === 48) writeFileSync('src/icon.rgba', raw)
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.concat(lines))),
    chunk('IEND', Buffer.alloc(0)),
  ])
  writeFileSync('extension/public/icon' + size + '.png', png)
}
