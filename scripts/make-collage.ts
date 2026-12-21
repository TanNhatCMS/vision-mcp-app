// make-collage.mjs — tạo fixture collage mèo+chó (Tester, chỉ dùng cho test).
// Chạy trên VM: bun scripts/make-collage.ts (dùng sharp của project).
import sharp from 'sharp'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const cat = await sharp(join(root, 'tests/fixtures/cat.jpg')).resize(600, 600, { fit: 'cover' }).toBuffer()
const dog = await sharp(join(root, 'tests/fixtures/dog.jpg')).resize(600, 600, { fit: 'cover' }).toBuffer()
await sharp({ create: { width: 1200, height: 600, channels: 3, background: { r: 255, g: 255, b: 255 } } })
  .composite([
    { input: cat, left: 0, top: 0 },
    { input: dog, left: 600, top: 0 },
  ])
  .png()
  .toFile(join(root, 'tests/fixtures/collage.png'))
console.log('collage.png 1200x600: cat trái, dog phải')
