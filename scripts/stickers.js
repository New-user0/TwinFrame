// Regenerate the original offline reaction loops. FFmpeg is a development dependency only.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const ffmpeg = createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg').path
const { sin, cos, PI, abs } = Math
const bg = 0x142930,
  coral = 0xff806b,
  cream = 0xfff3ce,
  gold = 0xffca5c,
  blue = 0x82dfce,
  dark = 0x15262d
mkdirSync('extension/public/stickers', { recursive: true })
for (let n = 0; n < 6; n++) {
  const frames = []
  for (let frame = 0; frame < 18; frame++) {
    const phase = (2 * PI * frame) / 18
    const rgb = Buffer.alloc(96 * 96 * 3)
    for (let j = 0; j < 96; j++)
      for (let i = 0; i < 96; i++) {
        let x = i - 48,
          y = j - 48,
          c = bg
        function circle(cx, cy, r, color) {
          if ((x - cx) ** 2 + (y - cy) ** 2 < r * r) c = color
        }
        function glint(cx, cy, r, color) {
          if (Math.sqrt(abs(x - cx)) + Math.sqrt(abs(y - cy)) < Math.sqrt(r)) c = color
        }
        for (let k = 0; k < 5; k++)
          glint(
            40 * sin(k * 5 + 0.4),
            39 * cos(k * 5 + 0.4),
            6 + 4 * sin(phase + 2 * k),
            k % 2 ? gold : blue,
          )
        if (n === 0) {
          y += 3 * sin(phase)
          for (let k = 0; k < 11; k++) {
            const cx = ((k * 13) % 41) - 20,
              cy = -10 - (k % 3) * 6 - 13 * Math.max(0, sin(phase + k * 1.7)) ** 3
            circle(cx, cy, 7, gold)
            circle(cx + 1, cy - 2, 5, cream)
          }
          if (y >= -8 && y <= 31 && abs(x) < 24 - 0.18 * y)
            c = Math.cos((14 * x) / (24 - 0.18 * y)) > 0 ? coral : cream
          if (y >= -10 && y <= -5 && abs(x) < 26) c = coral
          circle(0, 10, 10, gold)
          if (x >= -3 && x < 6 && abs(y - 10) < (6 - x) * 0.6) c = dark
        } else if (n === 1) {
          const s = 1 + 0.13 * sin(phase * 2)
          const a = x / (24 * s),
            b = -(y + 1) / (23 * s)
          if ((a * a + b * b - 1) ** 3 - a * a * b ** 3 < 0) c = coral
          circle(-13 * s, -15 * s, 4, cream)
        } else if (n === 2) {
          for (let k = 0; k < 20; k++) {
            const t = (frame / 18 + (k % 5) / 5) % 1,
              angle = (2 * PI * k) / 13
            const r = 10 + 30 * t
            circle(
              r * sin(angle),
              r * cos(angle) + 8 * t * t,
              4 - 2 * t,
              [coral, blue, cream, gold][k % 4],
            )
          }
          glint(0, 0, 19 + 6 * sin(phase), gold)
        } else {
          y += 4 * sin(phase * 2)
          if (n === 5) x += 4 * sin(phase)
          circle(0, 1, 30, gold)
          for (const side of [-1, 1]) {
            const cx = side * 12
            if (n === 5) {
              if (abs(x - cx) < 7 && abs(y + 6 + side * (x - cx) * 0.36) < 2) c = dark
              circle(side * 23, 6 + 5 * sin(phase * 2), 5, blue)
            } else {
              circle(cx, -6, 10, cream)
              circle(cx + (n === 3 ? 4 * sin(phase) : 0), -6, 7, dark)
              circle(cx - 2 + (n === 3 ? 4 * sin(phase) : 0), -9, 3, cream)
              if (n === 4) circle(side * 15, 5 + 4 * sin(phase), 4, blue)
            }
          }
          if (n === 3) circle(0, 12, 5, dark)
          else if (n === 4) {
            if (abs(x) < 7 && abs(y - 14 + 0.08 * x * x) < 1.6) c = dark
          } else if (y > 5) {
            circle(0, 6, 15, dark)
            if (x * x + (y - 6) ** 2 < 225) circle(0, 24, 11, coral)
          }
        }
        rgb.writeUIntBE(c, (j * 96 + i) * 3, 3)
      }
    frames.push(rgb)
  }
  const output = execFileSync(
    ffmpeg,
    [
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgb24',
      '-video_size',
      '96x96',
      '-framerate',
      '12',
      '-i',
      'pipe:0',
      '-filter_complex',
      'split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none',
      '-loop',
      '2',
      '-f',
      'gif',
      'pipe:1',
    ],
    { input: Buffer.concat(frames) },
  )
  writeFileSync('extension/public/stickers/' + n + '.gif', output)
}
