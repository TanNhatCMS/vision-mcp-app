// tools/upload-image.ts — ingest một ảnh thành asset (ke-hoach-app.md §3.4).
// Web UI / model gọi trước khi phân tích: trả asset_id để các tool vision_*
// dùng sau. KHÔNG gọi VLM.
// Input: đúng 1 trong image_base64 / image_path (+ filename? chỉ để ghi chú,
// không dùng làm tên file — tên file luôn là <sha256>.<ext>).
// Output: AssetRef { asset_id, width, height, sha256, mime_type }.
// Lệch khỏi kế hoạch (ghi rõ): kế hoạch MVP chỉ yêu cầu image_base64;
// thêm image_path để web UI có mục "Chọn ảnh từ workspace" (nhập đường dẫn
// file trên máy chạy server) mà không cần gửi base64 qua browser.

import { promises as fs } from "node:fs";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { decodeBase64Input } from "../image-input.js";
import { assetRefSchema } from "../../shared/schemas/asset.js";
import type { VisionService } from "../vision.js";

export interface UploadImageArgs {
  image_base64?: string;
  image_path?: string;
  filename?: string;
}

export async function handleUploadImage(service: VisionService, args: UploadImageArgs) {
  const provided = (["image_base64", "image_path"] as const).filter(
    (k) => args[k] !== undefined && args[k] !== "",
  );
  if (provided.length !== 1) {
    throw new Error("upload_image cần đúng 1 trong image_base64 / image_path (đưa 0 hoặc cả 2 đều không được).");
  }
  let buf: Buffer;
  let origin: string;
  if (args.image_base64 !== undefined && args.image_base64 !== "") {
    buf = decodeBase64Input(args.image_base64);
    origin = "upload";
  } else {
    const rawPath = args.image_path as string;
    let stat;
    try {
      stat = await fs.stat(rawPath);
    } catch {
      throw new Error(`image_path không tồn tại: ${rawPath} (đường dẫn tính trên máy chạy MCP server).`);
    }
    if (!stat.isFile()) {
      throw new Error(`image_path không phải file: ${rawPath}.`);
    }
    buf = await fs.readFile(rawPath);
    origin = "path";
  }
  const asset = await service.assets.ingest(buf, origin);
  return {
    asset_id: asset.asset_id,
    width: asset.width,
    height: asset.height,
    sha256: asset.sha256,
    mime_type: asset.mime_type,
  };
}

export function registerUploadImageTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    "upload_image",
    {
      title: "Upload an image as an asset",
      description:
        "Ingest an image into the asset store and return its asset_id for later vision_* calls. " +
        "Give exactly one of image_base64 (raw base64 or data-URI) or image_path (a file on the machine running this MCP server). " +
        "The image is stored content-addressed by SHA-256 (uploading the same image twice returns the same asset_id, no duplicate file). " +
        "Does not call the vision model.",
      inputSchema: z.object({
        image_base64: z
          .string()
          .min(1, "image_base64 không được rỗng")
          .optional()
          .describe("Ảnh dạng base64 thô hoặc data-URI."),
        image_path: z
          .string()
          .min(1, "image_path không được rỗng")
          .optional()
          .describe("Đường dẫn file ảnh trên máy đang chạy MCP server."),
        filename: z.string().max(255).optional().describe("Tên gốc (chỉ để tham khảo, không dùng làm tên file lưu)."),
      }),
      outputSchema: assetRefSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const output = await handleUploadImage(service, args as UploadImageArgs);
        return {
          content: [{ type: "text" as const, text: `Asset ${output.asset_id} (${output.width}x${output.height}, ${output.mime_type}).` }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: `upload_image thất bại: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );
}
