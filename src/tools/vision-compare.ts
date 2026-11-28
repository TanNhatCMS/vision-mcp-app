// tools/vision-compare.ts — so sánh hai ảnh (đổi tên từ compare_images,
// ke-hoach-app.md §3.2). Input mỗi ảnh: asset_id (ưu tiên) HOẶC đúng 1
// nguồn image1_*/image2_*.
// Thử multi-image trước (2 ảnh trong 1 request chat completions).
// Nếu llama.cpp server từ chối multi-image (HTTP 400/422, response rỗng/sai
// dạng) thì fallback trung thực: mô tả riêng từng ảnh rồi để VLM so sánh
// qua text — phương pháp nào dùng được ghi trong meta.comparison_method.
// Timeout/không tới được server thì lỗi luôn, không fallback (tránh dội thêm
// tải lên server đang chết).

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { VlmError } from "../vlm-client.js";
import {
  VISION_ANNOTATIONS,
  buildMeta,
  errorText,
  imageSourceShape,
  resolveToolImage,
} from "./shared.js";
import { toAnalysisResult, renderAnalysisText, visionOutputSchema, type VisionToolOutput } from "../contract.js";
import {
  COMPARE_JSON_INSTRUCTION,
  type AskResult,
  type VisionService,
} from "../vision.js";
import { INSPECT_PROMPT } from "./vision-inspect.js";

export const COMPARE_PROMPT =
  "Compare these two images (the first image, then the second image). " +
  "Describe what is the same and what is different: subjects, composition, colors, text, quality, and context. " +
  "Put the overall verdict in summary; each similarity or difference as one item in observations; " +
  "anything unclear in uncertainties. " +
  COMPARE_JSON_INSTRUCTION;

export interface VisionCompareArgs {
  image1_asset_id?: string;
  image1_base64?: string;
  image1_path?: string;
  image1_url?: string;
  image2_asset_id?: string;
  image2_base64?: string;
  image2_path?: string;
  image2_url?: string;
  prompt?: string;
  max_tokens: number;
}

function prefixedShape(prefix: "image1" | "image2"): Record<string, z.ZodTypeAny> {
  const out: Record<string, z.ZodTypeAny> = {};
  const src = imageSourceShape as Record<string, z.ZodTypeAny>;
  for (const [key, schema] of Object.entries(src)) {
    const suffix = key.replace("image_", "");
    out[`${prefix}_${suffix}`] = schema;
  }
  out[`${prefix}_asset_id`] = z
    .string()
    .min(1, `${prefix}_asset_id không được rỗng`)
    .optional()
    .describe("ID asset đã ingest cho ảnh này (ưu tiên).");
  return out;
}

export async function handleVisionCompare(
  service: VisionService,
  args: VisionCompareArgs,
): Promise<VisionToolOutput> {
  // Mỗi ảnh compare downscale về VLM_COMPARE_LONG_EDGE (mặc định 512):
  // 2 ảnh 768px prefill ~1800 token, tốc độ tụt còn ~5,9 token/s → vượt
  // timeout 300s trên CPU flex (đo thật 27/11, lần 4 + 5). 2 ảnh 512px
  // ≈ 900 token prompt, vừa 300s; so sánh tổng quan không cần 768px.
  const t1 = await resolveToolImage(
    service,
    args as unknown as Record<string, unknown>,
    "image1",
    service.compareLongEdge,
  );
  const t2 = await resolveToolImage(
    service,
    args as unknown as Record<string, unknown>,
    "image2",
    service.compareLongEdge,
  );
  const prompt = args.prompt
    ? `${COMPARE_PROMPT}\n\nAdditional instruction: ${args.prompt}`
    : COMPARE_PROMPT;
  let ask: AskResult;
  let method: "multi-image" | "describe-then-compare";
  try {
    ask = await service.ask([t1.image, t2.image], prompt, args.max_tokens, { task: "compare" });
    method = "multi-image";
  } catch (err) {
    // Chỉ fallback khi server từ chối multi-image; server chết/timeout thì lỗi luôn.
    if (
      err instanceof VlmError &&
      (err.kind === "http" || err.kind === "bad-response" || err.kind === "empty")
    ) {
      const d1 = await service.ask([t1.image], INSPECT_PROMPT, args.max_tokens, { task: "inspect" });
      const d2 = await service.ask([t2.image], INSPECT_PROMPT, args.max_tokens, { task: "inspect" });
      const textPrompt =
        "Compare these two images based on their descriptions below. " +
        "Do NOT claim to have seen the images directly — base the comparison only on the descriptions. " +
        "Put the overall verdict in summary; each similarity or difference as one item in observations; " +
        "anything unclear in uncertainties. " +
        `Description of image 1: ${d1.result.summary} ` +
        `Description of image 2: ${d2.result.summary} ` +
        COMPARE_JSON_INSTRUCTION;
      const cmp = await service.ask([], textPrompt, args.max_tokens, { task: "compare" });
      const fallbackNote =
        "VLM server không nhận nhiều ảnh trong một request nên so sánh được thực hiện qua mô tả text của từng ảnh (describe-then-compare) — chi tiết nhỏ có thể mất so với so sánh trực tiếp.";
      ask = {
        result: {
          ...cmp.result,
          uncertainties: [...cmp.result.uncertainties, fallbackNote],
        },
        usage: cmp.usage,
        elapsedMs: cmp.elapsedMs + d1.elapsedMs + d2.elapsedMs,
        cached: cmp.cached && d1.cached && d2.cached,
      };
      method = "describe-then-compare";
    } else {
      throw err;
    }
  }
  const analysis = toAnalysisResult(ask.result, t1.asset.asset_id, "compare", service.vlm.model, ask.cached);
  return {
    ...analysis,
    meta: buildMeta(service, ask, t1.image, { comparison_method: method }),
  };
}

export function registerVisionCompareTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    "vision_compare",
    {
      title: "Compare two images (Qwen2.5-VL)",
      description:
        "Compare two images using a local Qwen2.5-VL vision model: what is the same, what is different (subjects, composition, colors, text, quality, context). " +
        "Give one source per image: image1_asset_id/image2_asset_id (already uploaded assets — preferred) or image1_base64/image1_path/image1_url and image2_base64/image2_path/image2_url (image_path preferred when files are on the machine running this MCP server). " +
        "The verdict is in summary; each similarity/difference is one item in observations. " +
        "The server first tries sending both images in one request; if the VLM server rejects multi-image requests it falls back to describing each image separately and comparing the descriptions — the method actually used is reported in meta.comparison_method. " +
        "Each image is downscaled to VLM_COMPARE_LONG_EDGE (default 512px) before sending, so two images fit the context and time budget.",
      inputSchema: z.object({
        ...prefixedShape("image1"),
        ...prefixedShape("image2"),
        prompt: z
          .string()
          .min(1)
          .max(4000)
          .optional()
          .describe("Hướng dẫn thêm (vd chỉ so sánh bố cục, bỏ qua màu sắc)."),
        max_tokens: z.number().int().min(64).max(1024).default(768),
      }),
      outputSchema: visionOutputSchema,
      annotations: VISION_ANNOTATIONS,
    },
    async (args) => {
      try {
        const output = await handleVisionCompare(service, args as VisionCompareArgs);
        return {
          content: [{ type: "text" as const, text: renderAnalysisText(output) }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: errorText("vision_compare", err) }],
        };
      }
    },
  );
}
