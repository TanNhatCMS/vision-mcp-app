// tools/save-annotation.ts — lưu annotation (box/note) cho asset
// (ke-hoach-app.md §3.4). Lưu vào bảng annotations.
// kind=box bắt buộc có box (0–1000, validate chặt, không clamp);
// kind=note bỏ qua box. text tối đa 2000 ký tự.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { box1000Schema } from "./shared.js";
import type { VisionService } from "../vision.js";

export interface SaveAnnotationArgs {
  asset_id: string;
  kind: "box" | "note";
  box?: { x_min: number; y_min: number; x_max: number; y_max: number };
  text: string;
}

const saveAnnotationOutputSchema = z.object({
  annotation_id: z.number().int(),
  asset_id: z.string(),
});

export async function handleSaveAnnotation(service: VisionService, args: SaveAnnotationArgs) {
  const asset = service.assets.get(args.asset_id);
  if (!asset) {
    throw new Error(`asset_id không tồn tại: ${args.asset_id} — upload ảnh trước bằng upload_image.`);
  }
  if (args.kind === "box" && !args.box) {
    throw new Error("save_annotation kind=box cần có box (tọa độ 0–1000).");
  }
  if (args.box) {
    const { x_min, y_min, x_max, y_max } = args.box;
    if (x_min >= x_max || y_min >= y_max) {
      throw new Error(`box không hợp lệ: cần x_min < x_max và y_min < y_max (nhận ${x_min},${y_min},${x_max},${y_max}).`);
    }
  }
  // VisionService không giữ db trực tiếp — annotations đi qua AssetStore/db.
  // (AssetStore giữ VisionDb; thêm helper ở đây qua service.assets.)
  const id = service.assets.saveAnnotation(
    args.asset_id,
    args.kind,
    args.kind === "box" && args.box ? JSON.stringify(args.box) : null,
    args.text,
  );
  return { annotation_id: id, asset_id: args.asset_id };
}

export function registerSaveAnnotationTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    "save_annotation",
    {
      title: "Save an annotation on an asset",
      description:
        "Save an annotation on an asset: kind=box (a region with 0–1000 coordinates) or kind=note (a free-text note). " +
        "text is at most 2000 characters. Annotations are user input, rendered escaped by the UI.",
      inputSchema: z.object({
        asset_id: z.string().min(1, "asset_id không được rỗng"),
        kind: z.enum(["box", "note"]).describe("Loại annotation."),
        box: box1000Schema.optional().describe("Vùng theo tọa độ 0–1000 (bắt buộc khi kind=box)."),
        text: z.string().min(1, "text không được rỗng").max(2000, "text tối đa 2000 ký tự"),
      }),
      outputSchema: saveAnnotationOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        const output = await handleSaveAnnotation(service, args as SaveAnnotationArgs);
        return {
          content: [{ type: "text" as const, text: `Annotation ${output.annotation_id} trên ${output.asset_id}.` }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: `save_annotation thất bại: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );
}
