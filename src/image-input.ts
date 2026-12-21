// image-input.ts — resolve đúng 1 trong 3 nguồn ảnh → data URL + metadata.
// Quy tắc (ke-hoach.md §4.1/§4.3/§9): gửi ảnh gốc, KHÔNG tiền xử lý;
// chỉ downscale giữ tỷ lệ khi cạnh dài nhất vượt VLM_MAX_LONG_EDGE;
// không lưu ảnh xuống đĩa; không log byte ảnh.

import { promises as fs } from "node:fs";
import path from "node:path";
import dns from "node:dns";
import crypto from "node:crypto";
import sharp, { type Metadata } from "sharp";

export type ImageSource = "base64" | "path" | "url";
export type ImageFormat = "png" | "jpeg" | "webp";

export interface ImageInput {
  image_base64?: string;
  image_path?: string;
  image_url?: string;
}

export interface ResolvedImage {
  source: ImageSource;
  dataUrl: string;
  format: ImageFormat;
  bytes: number;
  width: number;
  height: number;
  downscaled: boolean;
  originalWidth: number;
  originalHeight: number;
  // SHA-256 của đúng byte đã gửi lên VLM (sau downscale nếu có) — khóa cache.
  hash: string;
  // Byte gốc trước downscale — asset store lưu đúng byte này để giữ độ
  // phân giải gốc (ảnh gửi VLM có thể đã downscale). Với crop, đây là
  // byte vùng đã cắt.
  sourceBytes: Buffer;
}

export interface ImageInputDeps {
  fetchImpl?: typeof fetch;
  maxBytes: number;
  maxLongEdge: number;
  fetchTimeoutMs: number;
  allowPrivateUrls: boolean;
}

const ALLOWED_FORMATS: ImageFormat[] = ["png", "jpeg", "webp"];

export function detectImageFormat(buf: Buffer): ImageFormat | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return "png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

function assertSize(bytes: number, maxBytes: number, what: string): void {
  if (bytes > maxBytes) {
    throw new Error(
      `ảnh quá lớn: ${what} ${(bytes / 1_048_576).toFixed(1)}MB vượt giới hạn ${(maxBytes / 1_048_576).toFixed(1)}MB (VLM_MAX_IMAGE_BYTES) — dùng ảnh nhỏ hơn.`,
    );
  }
}

// Kiểm tra IP private/reserved/loopback (chặn SSRF cho image_url).
export function isPrivateOrReservedIp(ip: string): boolean {
  // IPv4-mapped IPv6 (vd ::ffff:127.0.0.1) → xét phần IPv4.
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const v4 = mapped ? mapped[1] : ip;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split(".").map(Number);
    if (a === 10) return true; // 10/8
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 127) return true; // 127/8 loopback
    if (a === 169 && b === 254) return true; // link-local
    if (a === 0) return true; // 0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
    if (a === 192 && b === 0) return true; // 192.0.0.0/24 (trừ 192.0.0.9/32, bỏ qua)
    if (a >= 224) return true; // multicast + reserved
    return false;
  }
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::") return true;
  if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true; // fe80::/10
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // fc00::/7 unique-local
  return false;
}

async function assertPublicHostname(hostname: string, allowPrivate: boolean): Promise<void> {
  if (allowPrivate) return;
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local")) {
    throw new Error(`image_url trỏ tới host nội bộ (${hostname}) — bị chặn để tránh SSRF.`);
  }
  let addresses: dns.LookupAddress[];
  try {
    addresses = await dns.promises.lookup(hostname, { all: true });
  } catch {
    throw new Error(`không phân giải được host của image_url: ${hostname} — kiểm tra lại URL.`);
  }
  for (const addr of addresses) {
    if (isPrivateOrReservedIp(addr.address)) {
      throw new Error(
        `image_url trỏ tới địa chỉ nội bộ (${hostname} → ${addr.address}) — bị chặn để tránh SSRF.`,
      );
    }
  }
}

async function fetchImageWithRedirects(
  startUrl: string,
  deps: ImageInputDeps,
): Promise<Buffer> {
  let current = startUrl;
  for (let hop = 0; hop <= 3; hop++) {
    const u = new URL(current);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new Error(`image_url phải là http(s), nhận được: ${u.protocol}`);
    }
    await assertPublicHostname(u.hostname, deps.allowPrivateUrls);
    let res: Response;
    try {
      res = await (deps.fetchImpl ?? fetch)(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(deps.fetchTimeoutMs),
        headers: { "User-Agent": "vlm-vision/0.1.0" },
      });
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new Error(`tải ảnh từ image_url quá ${Math.round(deps.fetchTimeoutMs / 1000)}s — thử URL khác.`);
      }
      throw new Error(`không tải được ảnh từ image_url (${err instanceof Error ? err.message : String(err)}).`);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error(`image_url trả redirect ${res.status} nhưng không có Location.`);
      if (hop === 3) throw new Error("image_url redirect quá 3 lần — dùng URL trực tiếp tới ảnh.");
      current = new URL(loc, current).toString();
      continue;
    }
    if (!res.ok) {
      throw new Error(`tải ảnh từ image_url thất bại: HTTP ${res.status}.`);
    }
    // Đọc stream có chặn bytes (tránh response vô hạn).
    if (!res.body) throw new Error("tải ảnh từ image_url thất bại: response rỗng.");
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > deps.maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(
          `ảnh quá lớn: tải từ URL đã vượt ${(deps.maxBytes / 1_048_576).toFixed(1)}MB (VLM_MAX_IMAGE_BYTES) — dùng ảnh nhỏ hơn.`,
        );
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  throw new Error("image_url redirect quá 3 lần — dùng URL trực tiếp tới ảnh.");
}

async function toResolvedImage(
  buf: Buffer,
  source: ImageSource,
  maxLongEdge: number,
): Promise<ResolvedImage> {
  const format = detectImageFormat(buf);
  if (!format || !ALLOWED_FORMATS.includes(format)) {
    throw new Error(
      "ảnh không đúng định dạng cho phép (png, jpeg, webp) — kiểm tra lại file/URL/base64.",
    );
  }
let meta: Metadata;
  try {
    meta = await sharp(buf).metadata();
  } catch {
    throw new Error("không đọc được ảnh (file hỏng hoặc định dạng không hỗ trợ).");
  }
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) {
    throw new Error("không đọc được kích thước ảnh (file hỏng hoặc định dạng không hỗ trợ).");
  }
  let out = buf;
  let downscaled = false;
  let outWidth = width;
  let outHeight = height;
  if (Math.max(width, height) > maxLongEdge) {
    // Chỉ downscale giữ tỷ lệ, không xử lý gì thêm (bài học bench: không threshold/upscale).
    try {
      const resized = sharp(buf).resize({
        width: maxLongEdge,
        height: maxLongEdge,
        fit: "inside",
        withoutEnlargement: true,
      });
      out =
        format === "png"
          ? await resized.png().toBuffer()
          : format === "jpeg"
            ? await resized.jpeg({ quality: 90 }).toBuffer()
            : await resized.webp({ quality: 90 }).toBuffer();
      const outMeta = await sharp(out).metadata();
      outWidth = outMeta.width ?? width;
      outHeight = outMeta.height ?? height;
      downscaled = true;
    } catch {
      throw new Error("không downscale được ảnh quá lớn — thử ảnh nhỏ hơn.");
    }
  }
  const mime = format === "jpeg" ? "image/jpeg" : `image/${format}`;
  return {
    source,
    dataUrl: `data:${mime};base64,${out.toString("base64")}`,
    format,
    bytes: out.length,
    width: outWidth,
    height: outHeight,
    downscaled,
    originalWidth: width,
    originalHeight: height,
    hash: crypto.createHash("sha256").update(out).digest("hex"),
    sourceBytes: buf,
  };
}

// Resolve trực tiếp từ buffer (upload_image / create_crop dùng; không qua
// đường dẫn hay URL). Validate y hệt resolveImageInput.
export async function resolveImageBuffer(
  buf: Buffer,
  source: ImageSource,
  deps: ImageInputDeps,
  maxLongEdgeOverride?: number,
): Promise<ResolvedImage> {
  assertSize(buf.length, deps.maxBytes, "buffer");
  return toResolvedImage(buf, source, maxLongEdgeOverride ?? deps.maxLongEdge);
}

export interface CropBox1000 {
  x_min: number;
  y_min: number;
  x_max: number;
  y_max: number;
}

export interface CropRelative {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Cắt một vùng của ảnh đã resolve (theo box 0–1000 hoặc tỉ lệ 0–1).
// Box không hợp lệ (ngoài ảnh, rỗng, đảo chiều) → lỗi, không clamp lặng lẽ.
export async function cropResolvedImage(
  image: ResolvedImage,
  crop: { box?: CropBox1000; relative?: CropRelative },
  maxLongEdge: number,
): Promise<ResolvedImage> {
  const provided = [crop.box !== undefined, crop.relative !== undefined].filter(Boolean).length;
  if (provided !== 1) {
    throw new Error("crop_and_inspect cần đúng 1 trong box (tọa độ 0–1000) hoặc relative (tỉ lệ 0–1).");
  }
  let left: number;
  let top: number;
  let width: number;
  let height: number;
  if (crop.box) {
    const { x_min, y_min, x_max, y_max } = crop.box;
    for (const [name, v] of Object.entries({ x_min, y_min, x_max, y_max })) {
      if (!Number.isInteger(v) || v < 0 || v > 1000) {
        throw new Error(`box.${name} phải là số nguyên 0–1000, nhận được: ${String(v)}.`);
      }
    }
    if (x_min >= x_max || y_min >= y_max) {
      throw new Error(`box không hợp lệ: cần x_min < x_max và y_min < y_max (nhận ${x_min},${y_min},${x_max},${y_max}).`);
    }
    left = Math.floor((x_min / 1000) * image.width);
    top = Math.floor((y_min / 1000) * image.height);
    width = Math.max(1, Math.floor((x_max / 1000) * image.width) - left);
    height = Math.max(1, Math.floor((y_max / 1000) * image.height) - top);
  } else {
    const r = crop.relative as CropRelative;
    for (const [name, v] of Object.entries(r)) {
      if (typeof v !== "number" || Number.isNaN(v) || v < 0 || v > 1) {
        throw new Error(`relative.${name} phải là số 0–1, nhận được: ${String(v)}.`);
      }
    }
    if (r.width <= 0 || r.height <= 0 || r.x + r.width > 1 || r.y + r.height > 1) {
      throw new Error("relative box không hợp lệ: width/height phải > 0 và box phải nằm trong ảnh (x+width ≤ 1, y+height ≤ 1).");
    }
    left = Math.floor(r.x * image.width);
    top = Math.floor(r.y * image.height);
    width = Math.max(1, Math.floor(r.width * image.width));
    height = Math.max(1, Math.floor(r.height * image.height));
  }
  const buf = Buffer.from(image.dataUrl.split(",", 2)[1] ?? "", "base64");
  let cropped: Buffer;
  try {
    cropped = await sharp(buf).extract({ left, top, width, height }).toBuffer();
  } catch {
    throw new Error("không cắt được vùng ảnh đã cho — kiểm tra lại box.");
  }
  return toResolvedImage(cropped, image.source, maxLongEdge);
}

export function decodeBase64Input(raw: string): Buffer {
  let b64 = raw.trim();
  const dataUri = b64.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (dataUri) {
    if (!dataUri[2]) throw new Error("image_base64 dạng data-URI phải có ;base64.");
    b64 = dataUri[3];
  }
  b64 = b64.replace(/\s+/g, "");
  if (b64 === "" || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    throw new Error("image_base64 không phải base64 hợp lệ.");
  }
  const buf = Buffer.from(b64, "base64");
  if (buf.length === 0) throw new Error("image_base64 giải mã ra 0 byte.");
  return buf;
}

export async function resolveImageInput(
  input: ImageInput,
  deps: ImageInputDeps,
  maxLongEdgeOverride?: number,
): Promise<ResolvedImage> {
  const maxLongEdge = maxLongEdgeOverride ?? deps.maxLongEdge;
  const provided = (["image_base64", "image_path", "image_url"] as const).filter(
    (k) => input[k] !== undefined && input[k] !== "",
  );
  if (provided.length !== 1) {
    throw new Error(
      "chỉ đưa đúng 1 trong image_base64 / image_path / image_url (đưa 0 hoặc nhiều hơn 1 đều không được).",
    );
  }
  const [source] = provided;
  if (source === "image_base64") {
    const buf = decodeBase64Input(input.image_base64 as string);
    assertSize(buf.length, deps.maxBytes, "base64");
    return toResolvedImage(buf, "base64", maxLongEdge);
  }
  if (source === "image_path") {
    const rawPath = input.image_path as string;
    const abs = path.resolve(rawPath);
    let stat;
    try {
      stat = await fs.stat(abs);
    } catch {
      throw new Error(`image_path không tồn tại: ${rawPath} (đường dẫn tính trên máy chạy MCP server).`);
    }
    if (!stat.isFile()) {
      throw new Error(`image_path không phải file: ${rawPath}.`);
    }
    assertSize(stat.size, deps.maxBytes, "file");
    const resolved = await fs.realpath(abs);
    const buf = await fs.readFile(resolved);
    return toResolvedImage(buf, "path", maxLongEdge);
  }
  // image_url
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.image_url as string);
  } catch {
    throw new Error(`image_url không phải URL hợp lệ: ${input.image_url as string}.`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`image_url phải là URL http(s), nhận được: ${parsedUrl.protocol}`);
  }
  const buf = await fetchImageWithRedirects(input.image_url as string, deps);
  assertSize(buf.length, deps.maxBytes, "tải từ URL");
  return toResolvedImage(buf, "url", maxLongEdge);
}
