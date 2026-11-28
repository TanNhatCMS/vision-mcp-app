// tools/create-crop.ts — cắt một vùng của asset thành asset mới
// (ke-hoach-app.md §3.4; tách từ tool crop_and_inspect cũ).
// Crop server-side bằng sharp từ asset gốc đã lưu (dùng lại cropResolvedImage).
// Crop là asset mới có parent_asset_id. KHÔNG gọi VLM — phân tích vùng crop
// là việc của vision_inspect với asset_id của crop.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { cropResolvedImage, resolveImageInput } from "../image-input.js";
import { box1000Schema, relativeBoxSchema } from "./shared.js";
import type { VisionService } from "../vision.js";

export interface CreateCropArgs {
  asset_id: string;
  box?: { x_min: number; y_min: number; x_max: number; y_max: number };
  relative?: { x: number; y: number; width: number; height: number };
}

const createCropOutputSchema = z.object({
  asset_id: z.string(),
  parent_asset_id: z.string(),
  box: box1000Schema.describe("Vùng cắt đã chuẩn hóa về tọa độ 0–1000."),
  width: z.number().int(),
  height: z.number().int(),
  sha256: z.string(),
  mime_type: z.string(),
});

export async function handleCreateCrop(service: VisionService, args: CreateCropArgs) {
  const asset = service.assets.get(args.asset_id);
  if (!asset) {
    throw new Error(`asset_id không tồn tại: ${args.asset_id} — upload ảnh trước bằng upload_image.`);
  }
  const resolved = await resolveImageInput({ image_path: asset.path }, service.imageDeps);
  const cropped = await cropResolvedImage(
    resolved,
    { box: args.box, relative: args.relative },
    service.imageDeps.maxLongEdge,
  );
  const cropAsset = await service.assets.ingest(cropped.sourceBytes, "crop", asset.asset_id);
  const box1000 = args.box ?? {
    x_min: Math.round((args.relative?.x ?? 0) * 1000),
    y_min: Math.round((args.relative?.y ?? 0) * 1000),
    x_max: Math.round(((args.relative?.x ?? 0) + (args.relative?.width ?? 0)) * 1000),
    y_max: Math.round(((args.relative?.y ?? 0) + (args.relative?.height ?? 0)) * 1000),
  };
  return {
    asset_id: cropAsset.asset_id,
    parent_asset_id: asset.asset_id,
    box: box1000,
    width: cropAsset.width,
    height: cropAsset.height,
    sha256: cropAsset.sha256,
    mime_type: cropAsset.mime_type,
  };
}

export function registerCreateCropTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    "create_crop",
    {
      title: "Crop a region of an asset",
      description:
        "Crop a region of an already uploaded asset and store it as a new asset (with parent_asset_id pointing at the original). " +
        "Give asset_id plus exactly one of box (0–1000 coordinates) or relative (fractions 0–1). " +
        "Does not call the vision model — analyze the crop afterwards with vision_inspect using the new asset_id. " +
        "An invalid region (outside the image, empty, or inverted) is rejected, never silently clamped.",
      inputSchema: z.object({
        asset_id: z.string().min(1, "asset_id không được rỗng"),
        box: box1000Schema.optional().describe("Vùng cắt theo tọa độ 0–1000 (x_min, y_min, x_max, y_max)."),
        relative: relativeBoxSchema.optional().describe("Vùng cắt theo tỉ lệ 0–1 ({x, y, width, height})."),
      }),
      outputSchema: createCropOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        const output = await handleCreateCrop(service, args as CreateCropArgs);
        return {
          content: [{ type: "text" as const, text: `Crop ${output.asset_id} từ ${output.parent_asset_id} (${output.width}x${output.height}).` }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: `create_crop thất bại: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );
}
