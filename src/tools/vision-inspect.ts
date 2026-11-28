// tools/vision-inspect.ts — mô tả tổng quan một ảnh (đổi tên từ inspect_image,
// ke-hoach-app.md §3.2). Prompt mặc định tiếng Anh (theo bench); caller truyền
// prompt tiếng Việt vào field prompt để nhận mô tả tiếng Việt.
// Input: asset_id (ưu tiên) HOẶC đúng 1 trong image_base64/image_path/image_url
// (auto-ingest thành asset). Output: contract AnalysisResult + meta.
// Nếu asset là crop (có parent_asset_id) thì dùng prompt crop ngắn (2–3 câu)
// để tránh cắt JSON ở trần max_tokens — giữ nguyên fix vòng sửa 27/11.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  VISION_ANNOTATIONS,
  assetIdShape,
  buildMeta,
  cropKeyForAsset,
  errorText,
  extraPromptShape,
  imageSourceShape,
  resolveToolImage,
} from "./shared.js";
import { toAnalysisResult, renderAnalysisText, visionOutputSchema, type VisionToolOutput } from "../contract.js";
import {
  JSON_INSTRUCTION,
  type VisionService,
} from "../vision.js";

export const INSPECT_PROMPT =
  "Describe this image in detail: what it shows, the main objects and people, " +
  "any visible text (transcribe it exactly), colors, composition, and context. " +
  "Be specific and factual; do not guess details you cannot see. " +
  "Fill summary with the description; list notable objects in objects " +
  "(with bounding boxes when you can locate them, box null otherwise); " +
  "put any visible text in ocr_text; put extra notable details in observations; " +
  "put anything you are unsure about in uncertainties. " +
  JSON_INSTRUCTION;

// Prompt riêng cho vùng crop (giữ nguyên từ crop_and_inspect cũ): summary
// ngắn 2–3 câu để không chạm trần max_tokens (fix cắt JSON 27/11).
export const CROP_INSPECT_PROMPT =
  "This image is a crop of a larger image. Describe only what is visible in this crop in detail: " +
  "what it shows, the main objects and people, any visible text (transcribe it exactly), colors, and composition. " +
  "Be specific and factual; do not guess details you cannot see or what lies outside the crop. " +
  "Fill summary with the description — keep the summary short, 2–3 sentences; " +
  "list notable objects in objects; " +
  "put any visible text in ocr_text; put extra notable details in observations; " +
  "put anything you are unsure about in uncertainties. " +
  JSON_INSTRUCTION;

export interface VisionInspectArgs {
  asset_id?: string;
  image_base64?: string;
  image_path?: string;
  image_url?: string;
  prompt?: string;
  max_tokens: number;
}

export async function handleVisionInspect(
  service: VisionService,
  args: VisionInspectArgs,
): Promise<VisionToolOutput> {
  const { image, asset } = await resolveToolImage(
    service,
    args as unknown as Record<string, unknown>,
    "",
  );
  const basePrompt = asset.parent_asset_id ? CROP_INSPECT_PROMPT : INSPECT_PROMPT;
  const prompt = args.prompt ? `${basePrompt}\n\nAdditional instruction: ${args.prompt}` : basePrompt;
  const ask = await service.ask([image], prompt, args.max_tokens, {
    task: "inspect",
    cropKey: cropKeyForAsset(asset),
  });
  const analysis = toAnalysisResult(ask.result, asset.asset_id, "inspect", service.vlm.model, ask.cached);
  return { ...analysis, meta: buildMeta(service, ask, image) };
}

export function registerVisionInspectTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    "vision_inspect",
    {
      title: "Inspect image (Qwen2.5-VL)",
      description:
        "Describe an image in detail using a local Qwen2.5-VL vision model (llama.cpp server). " +
        "Give asset_id (an already uploaded asset — preferred) or exactly one of image_base64, image_path (a file on the machine running this MCP server), " +
        "or image_url. Images given by image_* are auto-ingested as assets and the result includes their asset_id. " +
        "Returns a structured result (summary, objects with optional bounding boxes, ocr_text, observations, uncertainties, confidence). " +
        "confidence is the model's own self-assessed confidence (0-1), not a measured value. " +
        "This is a general vision model, not a dedicated OCR engine, and it does not identify specific people by face. " +
        "It describes only what it can see and never guesses unseen details.",
      inputSchema: z.object({ ...assetIdShape, ...imageSourceShape, ...extraPromptShape }),
      outputSchema: visionOutputSchema,
      annotations: VISION_ANNOTATIONS,
    },
    async (args) => {
      try {
        const output = await handleVisionInspect(service, args as VisionInspectArgs);
        return {
          content: [{ type: "text" as const, text: renderAnalysisText(output) }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: errorText("vision_inspect", err) }],
        };
      }
    },
  );
}
