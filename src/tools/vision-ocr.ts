// Trích chữ trong ảnh; ocr.text là field chính.

import { z } from "zod";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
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
import { JSON_INSTRUCTION, type VisionService } from "../vision.js";
import { VISION_APP_RESOURCE_URI } from "../app.js";

export const EXTRACT_TEXT_PROMPT =
  "Transcribe ALL text visible in this image exactly, preserving line breaks as much as possible. " +
  "Do not add, correct, summarize, or translate the text. " +
  "If there is no text, return an empty ocr_text. " +
  "Put the full transcription in ocr_text; summary should be one short line " +
  "(e.g. '3 lines of text found'); " +
  "put anything unclear (illegible characters, cut-off text) in uncertainties. " +
  JSON_INSTRUCTION;

export interface VisionOcrArgs {
  asset_id?: string;
  image_base64?: string;
  image_path?: string;
  image_url?: string;
  prompt?: string;
  max_tokens: number;
}

export async function handleVisionOcr(
  service: VisionService,
  args: VisionOcrArgs,
): Promise<VisionToolOutput> {
  const { image, asset } = await resolveToolImage(
    service,
    args as unknown as Record<string, unknown>,
    "",
  );
  const prompt = args.prompt
    ? `${EXTRACT_TEXT_PROMPT}\n\nAdditional instruction: ${args.prompt}`
    : EXTRACT_TEXT_PROMPT;
  const ask = await service.ask([image], prompt, args.max_tokens, {
    task: "ocr",
    cropKey: cropKeyForAsset(asset),
  });
  const result = ask.result.summary === "" && ask.result.ocr_text === ""
    ? { ...ask.result, summary: "No text found in the image." }
    : ask.result;
  const analysis = toAnalysisResult(result, asset.asset_id, "ocr", service.vlm.model, ask.cached);
  return { ...analysis, meta: buildMeta(service, ask, image) };
}

export function registerVisionOcrTool(server: McpServer, service: VisionService): void {
  registerAppTool(
    server,
    "vision_ocr",
    {
      title: "Extract text from image (OCR, Qwen2.5-VL)",
      description:
        "Transcribe all visible text in an image (OCR) using a local Qwen2.5-VL vision model. " +
        "Give asset_id (an already uploaded asset — preferred) or exactly one of image_base64, image_path (preferred when the file is on the machine running this MCP server), or image_url. " +
        "The full transcription is in ocr.text; summary is a one-line note. " +
        "Text is transcribed exactly as seen — not corrected, summarized, or translated. " +
        "This is a general vision model, not a dedicated OCR engine: accuracy on small, blurry, or stylized text may be low, and illegible parts are reported in uncertainties.",
      inputSchema: z.object({
        ...assetIdShape,
        ...imageSourceShape,
        prompt: z
          .string()
          .min(1)
          .max(4000)
          .optional()
          .describe("Hướng dẫn thêm (vd chỉ trích một vùng chữ cụ thể)."),
        max_tokens: z.number().int().min(64).max(1024).default(512),
      }),
      outputSchema: visionOutputSchema,
      annotations: VISION_ANNOTATIONS,
      _meta: { ui: { resourceUri: VISION_APP_RESOURCE_URI } },
    },
    async (args) => {
      try {
        const output = await handleVisionOcr(service, args as VisionOcrArgs);
        return {
          content: [{ type: "text" as const, text: renderAnalysisText(output) }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: errorText("vision_ocr", err) }],
        };
      }
    },
  );
}
