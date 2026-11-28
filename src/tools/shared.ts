// tools/shared.ts — shape + helper dùng chung cho tool vision.
// Ưu tiên image_path (đường dẫn nội bộ) để tránh base64 phình request;
// base64 vẫn nhận nhưng tốn băng thông/token hơn (ghi trong mô tả tool).
// Sau refactor §1.4: mọi tool vision_* nhận thêm asset_id (ưu tiên nhất) —
// ảnh đã ingest thì phân tích thẳng từ file đã lưu, không gửi lại base64.

import { z } from "zod";
import { resolveImageInput, type ResolvedImage } from "../image-input.js";
import type { AssetRow } from "../assets.js";
import type { VisionService, AskResult } from "../vision.js";
import type { VisionResult } from "../vision.js";

export const assetIdShape = {
  asset_id: z
    .string()
    .min(1, "asset_id không được rỗng")
    .optional()
    .describe(
      "ID asset đã ingest (vd img_abc123...) — ưu tiên dùng cách này khi ảnh đã upload. " +
        "Nếu đưa asset_id thì không đưa image_base64/image_path/image_url nữa.",
    ),
};

export const imageSourceShape = {
  image_base64: z
    .string()
    .min(1, "image_base64 không được rỗng")
    .optional()
    .describe(
      "Ảnh dạng base64 thô hoặc data-URI. Chấp nhận nhưng tốn băng thông và token hơn image_path — dùng image_path khi file đã có trên máy chạy MCP server.",
    ),
  image_path: z
    .string()
    .min(1, "image_path không được rỗng")
    .optional()
    .describe(
      "Đường dẫn file ảnh trên máy đang chạy MCP server này. Ưu tiên dùng cách này khi có thể để tránh gửi base64 lớn.",
    ),
  image_url: z
    .string()
    .min(1, "image_url không được rỗng")
    .optional()
    .describe("URL http(s) tới ảnh (server tự tải về, chặn URL nội bộ để tránh SSRF)."),
};

export const extraPromptShape = {
  prompt: z
    .string()
    .min(1, "prompt không được rỗng")
    .max(4000, "prompt tối đa 4000 ký tự")
    .optional()
    .describe("Hướng dẫn thêm cho VLM (vd tập trung vào một chi tiết cụ thể)."),
  max_tokens: z
    .number()
    .int("max_tokens phải là số nguyên")
    .min(64, "max_tokens tối thiểu 64")
    .max(1024, "max_tokens tối đa 1024")
    .default(512)
    .describe("Số token tối đa cho phần trả lời của VLM (mặc định 512)."),
};

export const VISION_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

// Box cắt/annotate theo tọa độ 0–1000 và tỉ lệ 0–1 (dùng chung cho
// create_crop + save_annotation; validate chặt, sai → lỗi, không clamp).
export const box1000Schema = z.object({
  x_min: z.number().int().min(0).max(1000),
  y_min: z.number().int().min(0).max(1000),
  x_max: z.number().int().min(0).max(1000),
  y_max: z.number().int().min(0).max(1000),
});

export const relativeBoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

// Resolve đúng 1 nguồn ảnh trong args (prefix "" cho ảnh đơn, "image1"/"image2" cho compare).
// maxLongEdgeOverride: compare_images truyền cạnh nhỏ hơn (2 ảnh chia nhau context).
export async function resolvePrefixedImage(
  args: Record<string, unknown>,
  prefix: "" | "image1" | "image2",
  service: VisionService,
  maxLongEdgeOverride?: number,
): Promise<ResolvedImage> {
  const key = (suffix: "base64" | "path" | "url"): string =>
    prefix === "" ? `image_${suffix}` : `${prefix}_${suffix}`;
  return resolveImageInput(
    {
      image_base64: args[key("base64")] as string | undefined,
      image_path: args[key("path")] as string | undefined,
      image_url: args[key("url")] as string | undefined,
    },
    service.imageDeps,
    maxLongEdgeOverride,
  );
}

export interface ToolImage {
  image: ResolvedImage;
  asset: AssetRow;
}

// Resolve ảnh cho tool vision_*: asset_id (ưu tiên) HOẶC đúng 1 nguồn
// image_* (auto-ingest thành asset rồi phân tích, kết quả trả kèm asset_id).
// Trả về cả ảnh đã resolve và asset tương ứng.
export async function resolveToolImage(
  service: VisionService,
  args: Record<string, unknown>,
  prefix: "" | "image1" | "image2",
  maxLongEdgeOverride?: number,
): Promise<ToolImage> {
  const assetKey = prefix === "" ? "asset_id" : `${prefix}_asset_id`;
  const assetId = args[assetKey] as string | undefined;
  if (assetId !== undefined && assetId !== "") {
    const srcKey = (suffix: "base64" | "path" | "url"): string =>
      prefix === "" ? `image_${suffix}` : `${prefix}_${suffix}`;
    const extra = ["base64", "path", "url"].filter(
      (s) => args[srcKey(s as "base64" | "path" | "url")] !== undefined && args[srcKey(s as "base64" | "path" | "url")] !== "",
    );
    if (extra.length > 0) {
      throw new Error(
        `đã đưa ${assetKey} thì không đưa thêm image_* nữa (nhận thêm: ${extra.map((s) => srcKey(s as "base64" | "path" | "url")).join(", ")}).`,
      );
    }
    const asset = service.assets.get(assetId);
    if (!asset) {
      throw new Error(`asset_id không tồn tại: ${assetId} — upload ảnh trước bằng upload_image (hoặc kiểm tra lại ID).`);
    }
    const image = await resolveImageInput(
      { image_path: asset.path },
      service.imageDeps,
      maxLongEdgeOverride,
    );
    return { image, asset };
  }
  const image = await resolvePrefixedImage(args, prefix, service, maxLongEdgeOverride);
  const asset = await service.assets.ingest(image.sourceBytes, image.source);
  return { image, asset };
}

// Khóa crop cho cột cache: "" nếu không crop; "crop-of:<parent>" nếu asset
// là crop của asset khác (crop đổi hash ảnh nên key vốn đã khác; cột này
// để tra cứu/invalidate tường minh).
export function cropKeyForAsset(asset: AssetRow): string {
  return asset.parent_asset_id ? `crop-of:${asset.parent_asset_id}` : "";
}

export function imageMeta(image: ResolvedImage): VisionResult["meta"]["image"] {
  return {
    source: image.source,
    bytes: image.bytes,
    format: image.format,
    width: image.width,
    height: image.height,
    downscaled: image.downscaled,
  };
}

export function buildMeta(
  service: VisionService,
  ask: AskResult,
  image: ResolvedImage,
  extra?: Partial<VisionResult["meta"]>,
): VisionResult["meta"] {
  return {
    model: service.vlm.model,
    usage: ask.usage,
    elapsed_ms: ask.elapsedMs,
    cached: ask.cached,
    image: imageMeta(image),
    ...extra,
  };
}

export function errorText(tool: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return `${tool} thất bại: ${message}`;
}
