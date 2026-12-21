// Hỏi đáp về một ảnh.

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

export interface VisionAskArgs {
  asset_id?: string;
  image_base64?: string;
  image_path?: string;
  image_url?: string;
  question: string;
  max_tokens: number;
}

export async function handleVisionAsk(
  service: VisionService,
  args: VisionAskArgs,
): Promise<VisionToolOutput> {
  const { image, asset } = await resolveToolImage(
    service,
    args as unknown as Record<string, unknown>,
    "",
  );
  const prompt =
    `Answer this question about the image: "${args.question}". ` +
    "Base your answer ONLY on what is visible in the image. " +
    "If the question cannot be answered from the image, say so in uncertainties and keep the answer short. " +
    "Put the answer in summary; supporting visual evidence in observations. " +
    JSON_INSTRUCTION;
  const ask = await service.ask([image], prompt, args.max_tokens, {
    task: "ask",
    cropKey: cropKeyForAsset(asset),
  });
  const analysis = toAnalysisResult(ask.result, asset.asset_id, "ask", service.vlm.model, ask.cached);
  return { ...analysis, meta: buildMeta(service, ask, image) };
}

export function registerVisionAskTool(server: McpServer, service: VisionService): void {
  registerAppTool(
    server,
    "vision_ask",
    {
      title: "Answer a question about an image (Qwen2.5-VL)",
      description:
        "Answer a question about an image using a local Qwen2.5-VL vision model. " +
        "Give asset_id (an already uploaded asset — preferred) or exactly one of image_base64, image_path (preferred when the file is on the machine running this MCP server), or image_url, plus a question. " +
        "The answer is in summary; supporting visual evidence in observations. " +
        "The model answers only from what is visible — if the question cannot be answered from the image, that is reported in uncertainties instead of guessing.",
      inputSchema: z.object({
        ...assetIdShape,
        ...imageSourceShape,
        question: z
          .string()
          .min(1, "question không được rỗng")
          .max(2000, "question tối đa 2000 ký tự")
          .describe("Câu hỏi về ảnh (tiếng Việt hoặc tiếng Anh)."),
        max_tokens: z.number().int().min(64).max(1024).default(512),
      }),
      outputSchema: visionOutputSchema,
      annotations: VISION_ANNOTATIONS,
      _meta: { ui: { resourceUri: VISION_APP_RESOURCE_URI } },
    },
    async (args) => {
      try {
        const output = await handleVisionAsk(service, args as VisionAskArgs);
        return {
          content: [{ type: "text" as const, text: renderAnalysisText(output) }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: errorText("vision_ask", err) }],
        };
      }
    },
  );
}
