// Unit: assets — ingest 3 nguồn, dedup, thumbnail, delete đủ file +
// thumbnail + annotations + cache (không cascade crop con), upload_image
// sai MIME → lỗi.
import { test, expect } from "bun:test";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { VisionDb, CacheStore } from "../../packages/server/db.ts";
import { AssetStore, assetIdFromSha256 } from "../../packages/server/assets.ts";
import { handleUploadImage } from "../../packages/server/tools/upload-image.ts";
import { handleDeleteAsset } from "../../packages/server/tools/delete-asset.ts";
import { handleSaveAnnotation } from "../../packages/server/tools/save-annotation.ts";
import { makeService } from "./helpers.ts";

async function redPng(w: number, h: number): Promise<Buffer> {
  return sharp({
    create: { width: w, height: h, channels: 3, background: { r: 255, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
}

test("assetIdFromSha256: img_ + 12 ký tự base32, ổn định", () => {
  const id = assetIdFromSha256("a".repeat(64));
  expect(id).toMatch(/^img_[a-z2-7]{12}$/);
  expect(assetIdFromSha256("a".repeat(64))).toBe(id);
  expect(assetIdFromSha256("b".repeat(64))).not.toBe(id);
});

test("AssetStore.ingest: trùng ảnh → cùng asset_id, không tạo file mới", async () => {
  const { assets, dir } = await makeService();
  const buf = await redPng(16, 16);
  const a1 = await assets.ingest(buf, "upload");
  const a2 = await assets.ingest(buf, "upload");
  expect(a1.asset_id).toBe(a2.asset_id);
  expect(a1.sha256).toHaveLength(64);
  expect(a1.mime_type).toBe("image/png");
  expect(a1.width).toBe(16);
  const files = await fs.readdir(path.join(dir, "assets"));
  expect(files.filter((f) => f.endsWith(".png"))).toHaveLength(1);
  expect(files.filter((f) => f.endsWith(".thumb.jpg"))).toHaveLength(1);
  // Thumbnail đọc được, cạnh dài 320 (ảnh 16px không phóng to).
  const thumb = await assets.readThumbnail(a1);
  const meta = await sharp(thumb).metadata();
  expect(meta.format).toBe("jpeg");
  expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(16);
});

test("AssetStore.ingest: sai MIME → lỗi; file JPEG vẫn nhận", async () => {
  const { assets } = await makeService();
  await expect(assets.ingest(Buffer.from("not an image"), "upload")).rejects.toThrow("định dạng");
  const jpg = await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 255, b: 0 } },
  })
    .jpeg()
    .toBuffer();
  const a = await assets.ingest(jpg, "upload");
  expect(a.mime_type).toBe("image/jpeg");
  expect(a.path.endsWith(".jpg")).toBe(true);
});

test("handleUploadImage: base64 + image_path đều ingest được; 0/2 nguồn → lỗi", async () => {
  const { service: svc, dir } = await makeService();
  const buf = await redPng(8, 8);
  const out = await handleUploadImage(svc, { image_base64: buf.toString("base64") });
  expect(out.asset_id).toMatch(/^img_/);
  expect(out.width).toBe(8);
  const p = path.join(dir, "from-path.png");
  await fs.writeFile(p, buf);
  const out2 = await handleUploadImage(svc, { image_path: p });
  expect(out2.asset_id).toBe(out.asset_id); // cùng ảnh → dedup
  await expect(handleUploadImage(svc, {})).rejects.toThrow("đúng 1");
  await expect(
    handleUploadImage(svc, { image_base64: "AAAA", image_path: p }),
  ).rejects.toThrow("đúng 1");
  await expect(handleUploadImage(svc, { image_base64: "!!!not-base64!!!" })).rejects.toThrow("base64");
});

test("handleDeleteAsset: xóa đủ file + thumbnail + annotations + cache, KHÔNG xóa crop con", async () => {
  const { service: svc, assets, db, dir } = await makeService();
  const buf = await redPng(100, 100);
  const parent = await assets.ingest(buf, "upload");
  // Crop con (asset độc lập, parent_asset_id = parent).
  const { handleCreateCrop } = await import("../../packages/server/tools/create-crop.ts");
  const crop = await handleCreateCrop(svc, {
    asset_id: parent.asset_id,
    box: { x_min: 0, y_min: 0, x_max: 500, y_max: 500 },
  });
  // Annotation + cache hàng của parent.
  await handleSaveAnnotation(svc, { asset_id: parent.asset_id, kind: "note", text: "ghi chú" });
  const cache = new CacheStore(db, 10);
  cache.set("k-parent", "x", {
    imageSha256: parent.sha256,
    cropKey: "",
    task: "inspect",
    promptHash: "p",
    modelVersion: "local-vlm",
  });
  expect(cache.get("k-parent")).toBe("x");
  const out = await handleDeleteAsset(svc, { asset_id: parent.asset_id });
  expect(out.deleted).toBe(true);
  // File + thumb parent đã xóa; crop con còn nguyên.
  await expect(fs.stat(parent.path)).rejects.toThrow();
  await expect(fs.stat(parent.thumb_path)).rejects.toThrow();
  expect(assets.get(crop.asset_id)).toBeDefined();
  const cropRow = assets.get(crop.asset_id);
  await expect(fs.stat(cropRow?.path ?? "")).resolves.toBeDefined();
  // Annotation + cache của parent đã xóa.
  expect(db.listAnnotations(parent.asset_id)).toHaveLength(0);
  expect(cache.get("k-parent")).toBeUndefined();
  // Xóa asset không tồn tại → lỗi.
  await expect(handleDeleteAsset(svc, { asset_id: parent.asset_id })).rejects.toThrow("không tồn tại");
});
