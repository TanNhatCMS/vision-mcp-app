// scripts/make-fixtures.mjs — tạo fixture ảnh tự sinh cho integration test.
// text.png: ảnh có chữ ASCII đã biết trước (để assert OCR).
// large.png: ảnh 3000x2000 (để đo downscale).
// cat.jpg / dog.jpg tải riêng từ Wikimedia (xem README trong fixtures).
import sharp from "sharp";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "fixtures");

const svg = `<svg width="800" height="400" xmlns="http://www.w3.org/2000/svg">
  <rect width="800" height="400" fill="white"/>
  <text x="40" y="90" font-family="sans-serif" font-size="64" font-weight="bold" fill="black">HELLO VISION</text>
  <text x="40" y="180" font-family="sans-serif" font-size="48" fill="black">Line two: 12345</text>
  <text x="40" y="270" font-family="sans-serif" font-size="48" fill="black">The quick brown fox</text>
</svg>`;
await sharp(Buffer.from(svg)).png().toFile(path.join(dir, "text.png"));

await sharp({
  create: { width: 3000, height: 2000, channels: 3, background: { r: 30, g: 120, b: 200 } },
})
  .composite([
    {
      input: Buffer.from(
        `<svg width="3000" height="2000" xmlns="http://www.w3.org/2000/svg"><circle cx="1500" cy="1000" r="600" fill="yellow"/><rect x="200" y="200" width="500" height="400" fill="red"/></svg>`,
      ),
    },
  ])
  .png()
  .toFile(path.join(dir, "large.png"));

// small.png: ảnh nhỏ 400x300 (ít token) để kiểm chứng multi-image
// trong compare_images mà không tràn context -c 2048.
await sharp({
  create: { width: 400, height: 300, channels: 3, background: { r: 20, g: 160, b: 80 } },
})
  .composite([
    {
      input: Buffer.from(
        `<svg width="400" height="300" xmlns="http://www.w3.org/2000/svg"><circle cx="200" cy="150" r="80" fill="white"/></svg>`,
      ),
    },
  ])
  .png()
  .toFile(path.join(dir, "small.png"));

console.log("fixtures written to", dir);
