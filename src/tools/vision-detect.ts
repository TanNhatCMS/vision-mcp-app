// tools/vision-detect.ts — liệt kê đối tượng + bounding box (đổi tên từ
// detect_objects, ke-hoach-app.md §3.2). Box trả ra ở dạng tương đối 0–1
// (map ở biên — xem src/contract.ts); nội bộ VLM vẫn dùng hệ 0–1000.
// Box do VLM trả được validate chặt: sai → bỏ tọa độ + ghi uncertainties,
// KHÔNG BAO GIỜ bịa tọa độ. Độ tin cậy box phải kiểm chứng thực nghiệm —
// tool không cam kết box chính xác tuyệt đối.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  VISION_ANNOTATIONS,
  assetIdShape,
  buildMeta,
  cropKeyForAsset,
  errorText,
  imageSourceShape,
  resolveToolImage,
} from "./shared.js";
import { toAnalysisResult, renderAnalysisText, visionOutputSchema, type VisionToolOutput } from "../contract.js";
import { COORD_SYSTEM, JSON_INSTRUCTION, type VisionService } from "../vision.js";

export const DETECT_OBJECTS_PROMPT =
  "List every distinct object you can see in this image. " +
  "For each object give a short label and its bounding box as " +
  '{"x_min": int, "y_min": int, "x_max": int, "y_max": int} in 0-1000 coordinates ' +
  "(origin top-left, x increases to the right, y increases downward). " +
  "List at most 10 objects (the most prominent ones) — a longer list would be cut off before it is finished. " +
  "Only include objects you can locate with reasonable confidence; " +
  "if you cannot locate an object precisely, include it with box null instead of guessing coordinates. " +
  "Do not invent objects that are not visible. " +
  "Put the list in objects; summary should be one line with the total count; " +
  "put anything uncertain in uncertainties. " +
  JSON_INSTRUCTION;

export interface VisionDetectArgs {
  asset_id?: string;
  image_base64?: string;
  image_path?: string;
  image_url?: string;
  prompt?: string;
  max_tokens: number;
}

export async function handleVisionDetect(
  service: VisionService,
  args: VisionDetectArgs,
): Promise<VisionToolOutput> {
  const { image, asset } = await resolveToolImage(
    service,
    args as unknown as Record<string, unknown>,
    "",
  );
  const prompt = args.prompt
    ? `${DETECT_OBJECTS_PROMPT}\n\nAdditional instruction: ${args.prompt}`
    : DETECT_OBJECTS_PROMPT;
  const ask = await service.ask([image], prompt, args.max_tokens, {
    task: "detect",
    cropKey: cropKeyForAsset(asset),
  });
  const analysis = toAnalysisResult(ask.result, asset.asset_id, "detect", service.vlm.model, ask.cached);
  return { ...analysis, meta: buildMeta(service, ask, image) };
}

export function registerVisionDetectTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    "vision_detect",
    {
      title: "Detect objects in image (Qwen2.5-VL)",
      description:
        "List the objects visible in an image, each with a bounding box, using a local Qwen2.5-VL vision model. " +
        "Give asset_id (an already uploaded asset — preferred) or exactly one of image_base64, image_path (preferred when the file is on the machine running this MCP server), or image_url. " +
        `Objects are in objects[] (label + bbox, relative 0–1). ${COORD_SYSTEM} ` +
        "Boxes are the model's best estimate, not measured ground truth — verify before using them for anything precise; " +
        "if the model cannot locate an object it returns bbox null instead of guessing. " +
        "This is a general vision model, not a dedicated detector: small, occluded, or ambiguous objects may be missed or mislabeled.",
      inputSchema: z.object({
        ...assetIdShape,
        ...imageSourceShape,
        prompt: z
          .string()
          .min(1)
          .max(4000)
          .optional()
          .describe("Hướng dẫn thêm (vd chỉ tìm một loại đối tượng)."),
        max_tokens: z.number().int().min(64).max(1024).default(512),
      }),
      outputSchema: visionOutputSchema,
      annotations: VISION_ANNOTATIONS,
    },
    async (args) => {
      try {
        const output = await handleVisionDetect(service, args as VisionDetectArgs);
        return {
          content: [{ type: "text" as const, text: renderAnalysisText(output) }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: errorText("vision_detect", err) }],
        };
      }
    },
  );
}
