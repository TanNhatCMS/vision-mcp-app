// shared/schemas/analysis.ts — contract kết quả phân tích (ke-hoach-app.md §3.3).
// Single source of truth: server map từ VisionResult nội bộ sang schema này,
// web UI import type để render. Bbox ở đây là TỌA ĐỘ TƯƠNG ĐỐI 0–1
// (server nội bộ dùng 0–1000 — xem src/contract.ts, chia 1000 ở biên).
//
// Hai field thêm so với ví dụ §3.3 (ghi rõ lý do):
// - observations: §4.4b bắt UI compare hiển thị observations kèm summary
//   (summary compare lẫn thuộc tính 2 ảnh — giới hạn model 3B).
// - confidence: §4.3 bắt UI hiển thị confidence dạng text + chú thích.
import { z } from "zod";

export const ocrBlockSchema = z.object({
  text: z.string().describe("Một dòng chữ trích từ ocr_text."),
  bbox: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .nullable()
    .describe(
      "Tọa độ tương đối 0–1 [x_min,y_min,x_max,y_max]. null ở v1 vì prompt VLM " +
        "hiện tại không trả tọa độ từng block — không được bịa bbox cho block.",
    ),
});

export const analysisObjectSchema = z.object({
  label: z.string(),
  bbox: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .nullable()
    .describe("Tọa độ tương đối 0–1 [x_min,y_min,x_max,y_max]; null khi VLM không định vị được."),
  confidence: z.number().nullable().describe("VLM tự báo 0–1, không phải đo thật; null khi không báo."),
});

export const analysisTaskSchema = z.enum(["inspect", "ocr", "ask", "detect", "compare"]);
export type AnalysisTask = z.infer<typeof analysisTaskSchema>;

export const analysisResultSchema = z.object({
  asset_id: z.string(),
  task: analysisTaskSchema,
  summary: z.string(),
  ocr: z.object({
    text: z.string().describe("Toàn bộ chữ VLM trích được (chuỗi, giữ xuống dòng)."),
    blocks: z.array(ocrBlockSchema).describe("v1: tách theo dòng của ocr.text, bbox luôn null."),
  }),
  objects: z.array(analysisObjectSchema),
  observations: z.array(z.string()),
  uncertainties: z.array(z.string()),
  confidence: z.number().nullable().describe("VLM tự báo 0–1, không phải đo thật."),
  model: z.string().describe("Tên model VLM (VLM_MODEL, vd local-vlm)."),
  cached: z.boolean().describe("true khi kết quả lấy từ cache SQLite (không gọi VLM)."),
});

export type AnalysisResult = z.infer<typeof analysisResultSchema>;
export type OcrBlock = z.infer<typeof ocrBlockSchema>;
export type AnalysisObject = z.infer<typeof analysisObjectSchema>;
