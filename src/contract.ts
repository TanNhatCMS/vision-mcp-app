// contract.ts — mapping từ VisionResult nội bộ sang contract AnalysisResult
// trả cho model/App (ke-hoach-app.md §3.3).
// - bbox nội bộ 0–1000 (int) → tương đối 0–1, làm tròn 2 chữ số, tại biên này.
//   vision.ts KHÔNG đổi.
// - ocr.blocks v1 = tách theo dòng của ocr_text, bbox luôn null (không bịa
//   tọa độ — prompt VLM hiện tại không trả tọa độ block).
// - Output tool = AnalysisResult + meta (usage/elapsed_ms/image/crop/
//   comparison_method) để model + gate cũ vẫn thấy đủ thông tin chẩn đoán.

import { z } from "zod";
import {
  analysisResultSchema,
  type AnalysisResult,
  type AnalysisTask,
} from "../shared/schemas/analysis.js";
import { visionResultSchema, type VisionResult } from "./vision.js";

export const visionOutputSchema = analysisResultSchema.extend({
  meta: visionResultSchema.shape.meta,
});

export type VisionToolOutput = z.infer<typeof visionOutputSchema>;

// Render text ngắn cho content (structuredContent mang đầy đủ dữ liệu).
// Bbox hiển thị dạng tương đối 0–1 (đã map ở biên, không còn 0–1000).
export function renderAnalysisText(result: AnalysisResult): string {
  const lines: string[] = [];
  if (result.summary) lines.push(result.summary);
  if (result.task === "ocr" && result.ocr.text) {
    lines.push("", "--- OCR ---", result.ocr.text);
  }
  if (result.task === "detect" && result.objects.length > 0) {
    lines.push("", "--- Objects ---");
    for (const o of result.objects) {
      lines.push(
        o.bbox
          ? `- ${o.label} [${o.bbox.map((v) => v.toFixed(2)).join(",")}] (0–1)`
          : `- ${o.label} (không có tọa độ)`,
      );
    }
  }
  if (result.observations.length > 0) {
    lines.push("", "--- Observations ---");
    for (const o of result.observations) lines.push(`- ${o}`);
  }
  if (result.uncertainties.length > 0) {
    lines.push("", "--- Uncertainties ---");
    for (const u of result.uncertainties) lines.push(`- ${u}`);
  }
  if (result.confidence !== null) {
    lines.push("", `Confidence (VLM tự báo): ${result.confidence}`);
  }
  const text = lines.join("\n").trim();
  return text === "" ? "(VLM không trả nội dung nào)" : text;
}

function toRelative(v1000: number): number {
  return Math.round((v1000 / 1000) * 100) / 100;
}

function ocrBlocks(ocrText: string): { text: string; bbox: null }[] {
  if (!ocrText) return [];
  return ocrText
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => ({ text: line, bbox: null }));
}

export function toAnalysisResult(
  result: Omit<VisionResult, "meta">,
  assetId: string,
  task: AnalysisTask,
  model: string,
  cached: boolean,
): AnalysisResult {
  return {
    asset_id: assetId,
    task,
    summary: result.summary,
    ocr: { text: result.ocr_text, blocks: ocrBlocks(result.ocr_text) },
    objects: result.objects.map((o) => ({
      label: o.label,
      bbox: o.box
        ? [
            toRelative(o.box.x_min),
            toRelative(o.box.y_min),
            toRelative(o.box.x_max),
            toRelative(o.box.y_max),
          ] as [number, number, number, number]
        : null,
      confidence: o.confidence ?? null,
    })),
    observations: result.observations,
    uncertainties: result.uncertainties,
    confidence: result.confidence,
    model,
    cached,
  };
}
