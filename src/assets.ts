// assets.ts — asset store (ke-hoach-app.md §3.3).
// Ảnh lưu trên local disk, đặt tên theo nội dung: <sha256>.<ext>
// (content-addressed → upload trùng không tạo file mới, dedup miễn phí).
// Không dùng tên gốc của user làm tên file (tránh traversal + trùng tên).
// Thumbnail: sharp, cạnh dài 320px, JPEG q80, lưu cạnh asset.
// Metadata trong SQLite (bảng assets). Không có URL public tới file —
// asset chỉ đọc qua tool/resource của chính server này.

import { promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import sharp, { type Metadata } from "sharp";
import { detectImageFormat, type ImageFormat } from "./image-input.js";
import type { VisionDb, AssetRow } from "./db.js";

export type { AssetRow };

export interface AssetRecord extends AssetRow {}

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const THUMB_LONG_EDGE = 320;

// asset_id = img_ + 12 ký tự base32 của 60 bit đầu sha256.
export function assetIdFromSha256(sha256: string): string {
  const bytes = Buffer.from(sha256.slice(0, 16), "hex"); // 8 byte = 64 bit
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < 12) {
      bits -= 5;
      out += BASE32_ALPHABET[(acc >> bits) & 31];
    }
  }
  return `img_${out}`;
}

function fileNameFor(sha256: string, format: ImageFormat): string {
  return `${sha256}.${format === "jpeg" ? "jpg" : format}`;
}

export class AssetStore {
  constructor(
    private readonly db: VisionDb,
    private readonly assetDir: string,
    private readonly maxBytes: number,
  ) {}

  async init(): Promise<void> {
    await fs.mkdir(this.assetDir, { recursive: true });
  }

  get dir(): string {
    return this.assetDir;
  }

  // Ingest byte ảnh gốc → asset (dedup theo sha256). origin: upload/path/url/crop.
  async ingest(buf: Buffer, origin: string, parentAssetId: string | null = null): Promise<AssetRow> {
    const format = detectImageFormat(buf);
    if (!format) {
      throw new Error("ảnh không đúng định dạng cho phép (png, jpeg, webp) — kiểm tra lại file/URL/base64.");
    }
    if (buf.length > this.maxBytes) {
      throw new Error(
        `ảnh quá lớn: ${(buf.length / 1_048_576).toFixed(1)}MB vượt giới hạn ${(this.maxBytes / 1_048_576).toFixed(1)}MB (VLM_MAX_IMAGE_BYTES) — dùng ảnh nhỏ hơn.`,
      );
    }
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    const assetId = assetIdFromSha256(sha256);
    const existing = this.db.getAsset(assetId);
    if (existing) return existing;

    const fileName = fileNameFor(sha256, format);
    const filePath = path.join(this.assetDir, fileName);
    const thumbName = `${sha256}.thumb.jpg`;
    const thumbPath = path.join(this.assetDir, thumbName);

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

    // Ghi file nếu chưa có (2 tiến trình ingest trùng nhau: "wx" thua thì thôi).
    try {
      await fs.writeFile(filePath, buf, { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    try {
      const thumb = await sharp(buf)
        .resize({ width: THUMB_LONG_EDGE, height: THUMB_LONG_EDGE, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      await fs.writeFile(thumbPath, thumb, { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
        // Thumbnail lỗi thì không chặn ingest — đọc thumb sẽ sinh lại sau.
        console.error(`asset ${assetId}: không tạo được thumbnail: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const row: AssetRow = {
      asset_id: assetId,
      sha256,
      mime_type: format === "jpeg" ? "image/jpeg" : `image/${format}`,
      width,
      height,
      bytes: buf.length,
      path: filePath,
      thumb_path: thumbPath,
      origin,
      parent_asset_id: parentAssetId,
      created_at: new Date().toISOString(),
    };
    this.db.insertAsset(row);
    return this.db.getAsset(assetId) ?? row;
  }

  get(assetId: string): AssetRow | undefined {
    return this.db.getAsset(assetId);
  }

  // Annotation: lưu + liệt kê (bảng annotations; box lưu dạng JSON 0–1000).
  saveAnnotation(assetId: string, kind: string, boxJson: string | null, text: string): number {
    return this.db.insertAnnotation(assetId, kind, boxJson, text);
  }

  listAnnotations(assetId: string) {
    return this.db.listAnnotations(assetId);
  }

  list(limit: number): AssetRow[] {
    return this.db.listAssets(limit);
  }

  async readFile(asset: AssetRow): Promise<Buffer> {
    return fs.readFile(asset.path);
  }

  // Đọc thumbnail (320px). Nếu file thumb mất thì sinh lại từ ảnh gốc.
  async readThumbnail(asset: AssetRow, size: number = THUMB_LONG_EDGE): Promise<Buffer> {
    if (size === THUMB_LONG_EDGE) {
      try {
        return await fs.readFile(asset.thumb_path);
      } catch {
        // Rơi xuống sinh lại bên dưới.
      }
    }
    const buf = await this.readFile(asset);
    return sharp(buf)
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
  }

  // Xóa asset: file gốc + thumbnail + annotations + hàng cache của asset.
  // KHÔNG xóa cascade crop con — crop con là asset độc lập, user xóa riêng
  // (ke-hoach-app.md §3.4).
  async delete(assetId: string): Promise<boolean> {
    const asset = this.db.getAsset(assetId);
    if (!asset) return false;
    this.db.deleteAnnotationsForAsset(assetId);
    this.db.deleteCacheBySha256(asset.sha256);
    this.db.deleteAsset(assetId);
    await fs.rm(asset.path, { force: true });
    await fs.rm(asset.thumb_path, { force: true });
    return true;
  }
}
