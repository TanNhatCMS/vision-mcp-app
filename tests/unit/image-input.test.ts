// Unit: image-input — format, base64/path/url, SSRF, size, hash, crop (không cần VLM).
import { test, expect } from "bun:test";
import sharp from "sharp";
import {
  cropResolvedImage,
  detectImageFormat,
  isPrivateOrReservedIp,
  resolveImageInput,
  type ImageInputDeps,
} from "../../packages/server/image-input.ts";

const deps: ImageInputDeps = {
  maxBytes: 10_485_760,
  maxLongEdge: 1280,
  fetchTimeoutMs: 5000,
  allowPrivateUrls: false,
};

async function redPng(w: number, h: number): Promise<Buffer> {
  return sharp({
    create: { width: w, height: h, channels: 3, background: { r: 255, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
}

test("detectImageFormat: png/jpeg/webp theo magic bytes", async () => {
  expect(detectImageFormat(await redPng(4, 4))).toBe("png");
  const jpg = await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 255, b: 0 } },
  })
    .jpeg()
    .toBuffer();
  expect(detectImageFormat(jpg)).toBe("jpeg");
  const webp = await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 255 } },
  })
    .webp()
    .toBuffer();
  expect(detectImageFormat(webp)).toBe("webp");
  expect(detectImageFormat(Buffer.from("hello"))).toBeNull();
});

test("isPrivateOrReservedIp: chặn private/loopback/link-local, cho public qua", () => {
  for (const ip of ["10.0.0.5", "172.16.0.1", "172.31.255.1", "192.168.1.1", "127.0.0.1", "169.254.1.1", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "0.0.0.0", "100.64.0.1", "224.0.0.1"]) {
    expect(isPrivateOrReservedIp(ip)).toBe(true);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "192.169.0.1", "2001:4860:4860::8888"]) {
    expect(isPrivateOrReservedIp(ip)).toBe(false);
  }
});

test("resolveImageInput base64: đúng 1 nguồn, hash ổn định, data URL đúng mime", async () => {
  const buf = await redPng(8, 8);
  const b64 = buf.toString("base64");
  const r1 = await resolveImageInput({ image_base64: b64 }, deps);
  const r2 = await resolveImageInput({ image_base64: `data:image/png;base64,${b64}` }, deps);
  expect(r1.source).toBe("base64");
  expect(r1.format).toBe("png");
  expect(r1.width).toBe(8);
  expect(r1.height).toBe(8);
  expect(r1.downscaled).toBe(false);
  expect(r1.hash).toBe(r2.hash);
  expect(r1.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(r1.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
});

test("resolveImageInput: 0 nguồn và 2 nguồn đều lỗi", async () => {
  await expect(resolveImageInput({}, deps)).rejects.toThrow("đúng 1");
  const buf = await redPng(4, 4);
  await expect(
    resolveImageInput({ image_base64: buf.toString("base64"), image_path: "/tmp/x.png" }, deps),
  ).rejects.toThrow("đúng 1");
});

test("resolveImageInput base64 sai / không phải ảnh → lỗi", async () => {
  await expect(resolveImageInput({ image_base64: "!!!not-base64!!!" }, deps)).rejects.toThrow("base64");
  await expect(
    resolveImageInput({ image_base64: Buffer.from("hello world").toString("base64") }, deps),
  ).rejects.toThrow("định dạng");
});

test("resolveImageInput path không tồn tại → lỗi rõ ràng", async () => {
  await expect(resolveImageInput({ image_path: "/tmp/khong-ton-tai-xyz.png" }, deps)).rejects.toThrow(
    "không tồn tại",
  );
});

test("resolveImageInput url nội bộ (127.0.0.1, localhost) → chặn SSRF", async () => {
  await expect(resolveImageInput({ image_url: "http://127.0.0.1:9/x.png" }, deps)).rejects.toThrow("nội bộ");
  await expect(resolveImageInput({ image_url: "http://localhost:8080/x.png" }, deps)).rejects.toThrow("nội bộ");
});

test("resolveImageInput url: fetch mock trả PNG → resolve được; sai scheme → lỗi", async () => {
  const buf = await redPng(16, 16);
  const fetchOk = (async () =>
    new Response(buf, { status: 200, headers: { "Content-Type": "image/png" } })) as unknown as typeof fetch;
  const r = await resolveImageInput(
    { image_url: "https://example.com/a.png" },
    { ...deps, fetchImpl: fetchOk },
  );
  expect(r.source).toBe("url");
  expect(r.format).toBe("png");
  await expect(resolveImageInput({ image_url: "ftp://example.com/a.png" }, deps)).rejects.toThrow("http(s)");
});

test("downscale: ảnh 3000x2000 → cạnh dài 1280, hash đổi, mô tả đúng", async () => {
  const big = await sharp({
    create: { width: 3000, height: 2000, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .png()
    .toBuffer();
  const r = await resolveImageInput({ image_base64: big.toString("base64") }, deps);
  expect(r.downscaled).toBe(true);
  expect(r.width).toBe(1280);
  expect(r.height).toBe(853);
  expect(r.originalWidth).toBe(3000);
  expect(r.bytes).toBeLessThan(big.length);
});

test("downscale override: maxLongEdgeOverride=512 thắng deps (compare 2 ảnh)", async () => {
  const big = await sharp({
    create: { width: 3000, height: 2000, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .png()
    .toBuffer();
  const r = await resolveImageInput({ image_base64: big.toString("base64") }, deps, 512);
  expect(r.downscaled).toBe(true);
  expect(r.width).toBe(512);
  expect(r.height).toBe(341);
});

test("cropResolvedImage: box 0–1000 cắt đúng vùng; box sai → lỗi, không clamp", async () => {
  const buf = await redPng(100, 100);
  const img = await resolveImageInput({ image_base64: buf.toString("base64") }, deps);
  const cropped = await cropResolvedImage(img, { box: { x_min: 0, y_min: 0, x_max: 500, y_max: 500 } }, 1280);
  expect(cropped.width).toBe(50);
  expect(cropped.height).toBe(50);
  expect(cropped.hash).not.toBe(img.hash);
  const rel = await cropResolvedImage(img, { relative: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }, 1280);
  expect(rel.width).toBe(50);
  expect(rel.height).toBe(50);
  await expect(
    cropResolvedImage(img, { box: { x_min: 500, y_min: 0, x_max: 500, y_max: 100 } }, 1280),
  ).rejects.toThrow("không hợp lệ");
  await expect(
    cropResolvedImage(img, { box: { x_min: 0, y_min: 0, x_max: 1001, y_max: 100 } }, 1280),
  ).rejects.toThrow("0–1000");
  await expect(
    cropResolvedImage(img, { relative: { x: 0.8, y: 0, width: 0.5, height: 0.5 } }, 1280),
  ).rejects.toThrow("không hợp lệ");
  await expect(
    cropResolvedImage(img, { box: { x_min: 0, y_min: 0, x_max: 500, y_max: 500 }, relative: { x: 0, y: 0, width: 0.5, height: 0.5 } }, 1280),
  ).rejects.toThrow("đúng 1");
});
