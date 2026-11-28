// vision.ts — lớp dịch vụ chung cho cả 6 tool.
// - Một shape response chung (summary/objects/ocr_text/observations/
//   uncertainties/confidence) + meta (model, usage, elapsed_ms, cached).
// - Ép VLM trả JSON đúng shape qua prompt; parse lenient + validate box
//   (box sai → bỏ tọa độ + ghi uncertainties, KHÔNG bịa tọa độ).
// - Cache LRU theo image_hash + prompt + model_version.
// - confidence là số 0–1 do VLM TỰ ĐÁNH GIÁ qua prompt (không phải đo thật).

import crypto from "node:crypto";
import { z } from "zod";
import type { CacheParts } from "./db.js";
import type { ImageInputDeps, ResolvedImage } from "./image-input.js";
import { VlmClient, VlmQueue, type VlmUsage } from "./vlm-client.js";

export const COORD_SYSTEM =
  "Bounding box dùng hệ tọa độ 0–1000 (gốc trên-trái, x tăng sang phải, y tăng xuống dưới); " +
  "x_min/y_min/x_max/y_max là số nguyên 0–1000.";

export const JSON_INSTRUCTION =
  "Respond with ONLY a JSON object (no markdown fences, no extra text) with this exact shape: " +
  '{"summary": string, "objects": [{"label": string, "box": {"x_min": int, "y_min": int, "x_max": int, "y_max": int} | null, "confidence": number 0-1 or null}], ' +
  '"ocr_text": string, "observations": [string], "uncertainties": [string], "confidence": number 0-1 or null}. ' +
  "Use an empty string, empty array, or null for fields that do not apply. " +
  "confidence is your own self-assessed confidence (0-1), not a measured value. " +
  "If you are unsure about an object's bounding box, return box null for that object instead of guessing coordinates.";

// JSON instruction riêng cho compare_images: KHÔNG có field "objects".
// Đo thật 27/11: dặn "leave objects empty (at most 3)" trong prompt
// compare vẫn bị model phớt lờ — model sinh objects kèm box rồi chạm
// trần max_tokens, JSON cắt dở (Tester case 9, 768 token). Bỏ hẳn
// objects khỏi shape yêu cầu thì model không tốn token cho nó nữa;
// parser (vlmJsonSchema) đã để objects optional nên response không có
// objects vẫn parse sạch.
export const COMPARE_JSON_INSTRUCTION =
  "Respond with ONLY a JSON object (no markdown fences, no extra text) with this exact shape: " +
  '{"summary": string, "ocr_text": string, "observations": [string], "uncertainties": [string], "confidence": number 0-1 or null}. ' +
  "Use an empty string, empty array, or null for fields that do not apply. " +
  "confidence is your own self-assessed confidence (0-1), not a measured value.";

export const visionResultSchema = z.object({
  summary: z.string(),
  objects: z.array(
    z.object({
      label: z.string(),
      box: z
        .object({
          x_min: z.number().int(),
          y_min: z.number().int(),
          x_max: z.number().int(),
          y_max: z.number().int(),
        })
        .nullable(),
      confidence: z.number().nullable().optional(),
    }),
  ),
  ocr_text: z.string(),
  observations: z.array(z.string()),
  uncertainties: z.array(z.string()),
  confidence: z.number().nullable(),
  meta: z.object({
    model: z.string(),
    usage: z
      .object({
        prompt_tokens: z.number(),
        completion_tokens: z.number(),
        total_tokens: z.number(),
      })
      .nullable(),
    elapsed_ms: z.number(),
    cached: z.boolean(),
    comparison_method: z.enum(["multi-image", "describe-then-compare"]).optional(),
    image: z.object({
      source: z.enum(["base64", "path", "url"]),
      bytes: z.number(),
      format: z.string(),
      width: z.number(),
      height: z.number(),
      downscaled: z.boolean(),
    }),
    crop: z
      .object({
        x_min: z.number(),
        y_min: z.number(),
        x_max: z.number(),
        y_max: z.number(),
        original_width: z.number(),
        original_height: z.number(),
      })
      .optional(),
  }),
});

export type VisionResult = z.infer<typeof visionResultSchema>;

// Schema lenient để parse JSON thô của VLM (field thiếu → mặc định rỗng).
// Box chấp nhận cả 2 dạng VLM hay trả: object {x_min,...} và mảng
// [x_min, y_min, x_max, y_max] (Qwen2.5-VL trên stand-in trả dạng mảng).
const boxObjectSchema = z.object({
  x_min: z.number(),
  y_min: z.number(),
  x_max: z.number(),
  y_max: z.number(),
});
const vlmJsonSchema = z
  .object({
    summary: z.string().optional(),
    objects: z
      .array(
        z
          .object({
            label: z.string(),
            box: z
              .union([boxObjectSchema, z.array(z.number()).length(4), z.null()])
              .optional(),
            confidence: z.number().nullable().optional(),
          })
          .passthrough(),
      )
      .optional(),
    ocr_text: z.string().optional(),
    observations: z.array(z.string()).optional(),
    uncertainties: z.array(z.string()).optional(),
    confidence: z.number().nullable().optional(),
  })
  .passthrough();

type VlmBoxInput =
  | { x_min: number; y_min: number; x_max: number; y_max: number }
  | number[]
  | null
  | undefined;

function normalizeBox(box: VlmBoxInput): { x_min: number; y_min: number; x_max: number; y_max: number } | null {
  if (box === null || box === undefined) return null;
  if (Array.isArray(box)) {
    // Schema Zod đã bắt .length(4); kiểm tra lại cho chắc (mảng lạ → bỏ).
    if (box.length !== 4) return null;
    return { x_min: box[0], y_min: box[1], x_max: box[2], y_max: box[3] };
  }
  return box;
}

// --- Trích JSON chịu lỗi (F2, vòng sửa App 1) ---
// VLM hay trả JSON sai cú pháp (thiếu `]` đóng mảng) hoặc bị cắt dở ở trần
// max_tokens. Parser cũ (first-`{` → last-`}`, một lần JSON.parse) vứt bỏ
// toàn bộ kết quả trong cả hai trường hợp, rồi parseVisionJson đổ JSON thô
// vào summary cho user đọc. Parser mới: brace-matching + vá lỗi xác định
// (thiếu closer / chuỗi cắt dở / phẩy thừa), kiểm chứng bằng JSON.parse +
// vlmJsonSchema — chỉ nhận bản vá nào parse được VÀ khớp shape.
// Không phụ thuộc thông báo lỗi của JSON.parse (Bun/JSC không cho vị trí
// lỗi, Node/V8 có) nên chạy giống nhau trên cả hai engine.

const FALLBACK_SUMMARY_TRUNCATED =
  "VLM trả kết quả nhưng JSON bị cắt dở ở giới hạn token nên chỉ trích được một phần — xem uncertainties.";
const FALLBACK_SUMMARY_SYNTAX =
  "VLM trả JSON sai cú pháp, không trích được kết quả — xem uncertainties.";
const FALLBACK_SUMMARY_SHAPE =
  "VLM trả JSON không khớp dạng yêu cầu, không trích được kết quả — xem uncertainties.";

const UNCERTAINTY_TRUNCATED =
  "VLM trả JSON bị cắt dở ở trần max_tokens — một phần kết quả có thể thiếu; các field đã trích được vẫn hiển thị.";
const UNCERTAINTY_SYNTAX =
  "VLM trả JSON sai cú pháp, không trích được đầy đủ kết quả — các field khác để trống.";
const UNCERTAINTY_SHAPE =
  "VLM trả JSON không khớp shape yêu cầu — các field khác để trống.";

export interface JsonExtract {
  value: unknown | null;
  /** true khi text kết thúc giữa chừng với brace/chuỗi chưa đóng → VLM bị cắt ở trần token. */
  truncated: boolean;
}
interface ScanInfo {
  stack: Array<"{" | "[">;
  inString: boolean;
  commas: number[];
  trailingCommas: number[];
  strayCloser: number | null;
}

// Quét cấu trúc JSON trong s[0..end): stack container đang mở, vị trí các
// dấu phẩy ngoài chuỗi, phẩy thừa, closer thừa đầu tiên. Tôn trọng chuỗi
// và escape (\" không đóng chuỗi, { } trong chuỗi không tính).
function scanJsonStructure(s: string, end: number): ScanInfo {
  const stack: Array<"{" | "["> = [];
  const commas: number[] = [];
  const trailingCommas: number[] = [];
  let strayCloser: number | null = null;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < end; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      stack.push(ch);
      continue;
    }
    if (ch === "}" || ch === "]") {
      const expected = ch === "}" ? "{" : "[";
      if (stack.length > 0 && stack[stack.length - 1] === expected) stack.pop();
      else if (strayCloser === null) strayCloser = i;
      continue;
    }
    if (ch === ",") {
      commas.push(i);
      let j = i + 1;
      while (j < end && /\s/.test(s[j])) j++;
      if (j < end && (s[j] === "}" || s[j] === "]")) trailingCommas.push(i);
    }
  }
  return { stack, inString, commas, trailingCommas, strayCloser };
}

// Tìm object JSON bắt đầu tại start: trả vị trí ngay sau `}` đóng tương
// ứng, hoặc null + truncated=true nếu hết text mà brace/chuỗi chưa đóng.
function matchBraces(t: string, start: number): { end: number | null; truncated: boolean } {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return { end: i + 1, truncated: false };
    }
  }
  return { end: null, truncated: true };
}

// Các bản vá ứng viên cho một chuỗi JSON lỗi (xác định, có thứ tự ưu tiên).
// Mỗi ứng viên phải tự chứng minh bằng JSON.parse + schema ở tầng trên.
function repairCandidates(s: string): string[] {
  const out: string[] = [];
  const push = (c: string) => {
    if (c !== s && !out.includes(c)) out.push(c);
  };
  const info = scanJsonStructure(s, s.length);
  // 1. Chuỗi cắt dở ở cuối: đóng chuỗi.
  if (info.inString) push(s + '"');
  // 2. Thiếu closer ở cuối: đóng hết container còn mở.
  if (info.stack.length > 0) {
    const closers = [...info.stack].reverse().map((c) => (c === "{" ? "}" : "]")).join("");
    push(s + closers);
  }
  // 3. Thiếu closer giữa chừng: chèn closer trước dấu phẩy, thử từ cuối lên
  // đầu (điểm lỗi thường nằm gần cuối chuỗi). Closer theo container trên
  // cùng của stack tại dấu phẩy đó.
  const commas = [...info.commas].reverse().slice(0, 12);
  for (const cpos of commas) {
    const at = scanJsonStructure(s, cpos);
    if (at.stack.length === 0) continue;
    const top = at.stack[at.stack.length - 1];
    push(s.slice(0, cpos) + (top === "{" ? "}" : "]") + s.slice(cpos));
  }
  // 4. Dấu phẩy thừa trước } hoặc ].
  for (const cpos of info.trailingCommas) push(s.slice(0, cpos) + s.slice(cpos + 1));
  // 5. Closer thừa không khớp stack: bỏ ký tự đó.
  if (info.strayCloser !== null) {
    push(s.slice(0, info.strayCloser) + s.slice(info.strayCloser + 1));
  }
  return out;
}

// Thử JSON.parse, nếu lỗi thì thử lần lượt các bản vá (tìm theo chiều sâu,
// tối đa 3 lần vá). Bản parse nguyên văn được nhận luôn (kể cả sai shape —
// tầng trên xử lý nhánh shape); bản VÁ chỉ được nhận khi parse được VÀ khớp
// vlmJsonSchema — tránh "vá sai thành shape lạ" (vd đóng box sớm làm mất y_max).
function tryParseWithRepairs(candidate: string): unknown | null {
  if (candidate.length > 8000) return null;
  try {
    return JSON.parse(candidate);
  } catch {
    // Cần vá — xem dưới.
  }
  const seen = new Set<string>();
  function attempt(s: string, depth: number): unknown | null {
    try {
      const v: unknown = JSON.parse(s);
      return vlmJsonSchema.safeParse(v).success ? v : null;
    } catch {
      // Chưa parse được → thử vá.
    }
    if (depth >= 3 || seen.has(s)) return null;
    seen.add(s);
    for (const next of repairCandidates(s)) {
      const v = attempt(next, depth + 1);
      if (v !== null) return v;
    }
    return null;
  }
  return attempt(candidate, 0);
}

// Bỏ fence markdown ở đầu/cuối text (cả khi chỉ có fence mở vì JSON bị cắt).
function stripFence(t: string): string {
  const full = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (full) return full[1].trim();
  return t
    .replace(/^```(?:json)?[ \t]*\r?\n?/, "")
    .replace(/\s*```\s*$/, "")
    .trim();
}

export function extractJsonObjectDetailed(text: string): JsonExtract {
  const t = stripFence(text.trim());
  const start = t.indexOf("{");
  if (start === -1) return { value: null, truncated: false };
  const { end, truncated } = matchBraces(t, start);
  const candidate = end !== null ? t.slice(start, end) : t.slice(start);
  return { value: tryParseWithRepairs(candidate), truncated };
}

export function extractJsonObject(text: string): unknown | null {
  return extractJsonObjectDetailed(text).value;
}

// Trích field "summary" (chuỗi) trong text JSON — kể cả khi JSON lỗi/cắt dở
// không parse được, miễn là trường summary còn nguyên vẹn.
function extractSummaryField(text: string): string | null {
  const m = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(stripFence(text.trim()));
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`);
  } catch {
    return m[1];
  }
}

function validBox(
  box: { x_min: number; y_min: number; x_max: number; y_max: number } | null | undefined,
  label: string,
  uncertainties: string[],
): { x_min: number; y_min: number; x_max: number; y_max: number } | null {
  if (box === null || box === undefined) return null;
  const { x_min, y_min, x_max, y_max } = box;
  const ints = [x_min, y_min, x_max, y_max].every(
    (v) => typeof v === "number" && Number.isFinite(v),
  );
  if (!ints) {
    uncertainties.push(`VLM trả bounding box không phải số cho "${label}" nên đã bỏ tọa độ.`);
    return null;
  }
  const rounded = {
    x_min: Math.round(x_min),
    y_min: Math.round(y_min),
    x_max: Math.round(x_max),
    y_max: Math.round(y_max),
  };
  if (
    rounded.x_min < 0 || rounded.x_min > 1000 ||
    rounded.y_min < 0 || rounded.y_min > 1000 ||
    rounded.x_max < 0 || rounded.x_max > 1000 ||
    rounded.y_max < 0 || rounded.y_max > 1000 ||
    rounded.x_min >= rounded.x_max ||
    rounded.y_min >= rounded.y_max
  ) {
    uncertainties.push(
      `VLM trả bounding box không hợp lệ cho "${label}" (${rounded.x_min},${rounded.y_min},${rounded.x_max},${rounded.y_max}) nên đã bỏ tọa độ — không dùng tọa độ này.`,
    );
    return null;
  }
  return rounded;
}

function validConfidence(value: unknown, uncertainties: string[]): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    uncertainties.push("VLM trả confidence ngoài khoảng 0–1 nên đã bỏ giá trị này.");
    return null;
  }
  return value;
}

export function parseVisionJson(rawText: string): Omit<VisionResult, "meta"> {
  const uncertainties: string[] = [];
  const { value: parsed, truncated } = extractJsonObjectDetailed(rawText);
  if (parsed === null) {
    // Không parse được JSON (kể cả sau khi vá). Không đổ JSON thô vào summary:
    // trích field summary nếu còn nguyên, nếu không thì câu thân thiện.
    const summaryField = extractSummaryField(rawText);
    if (truncated) {
      return {
        summary: summaryField ?? FALLBACK_SUMMARY_TRUNCATED,
        objects: [],
        ocr_text: "",
        observations: [],
        uncertainties: [...uncertainties, UNCERTAINTY_TRUNCATED],
        confidence: null,
      };
    }
    if (rawText.includes("{")) {
      return {
        summary: summaryField ?? FALLBACK_SUMMARY_SYNTAX,
        objects: [],
        ocr_text: "",
        observations: [],
        uncertainties: [...uncertainties, UNCERTAINTY_SYNTAX],
        confidence: null,
      };
    }
    // Text thường, không phải JSON → giữ hành vi cũ (summary = text thô).
    return {
      summary: rawText.trim().slice(0, 4000),
      objects: [],
      ocr_text: "",
      observations: [],
      uncertainties: [
        ...uncertainties,
        "VLM không trả JSON đúng dạng — toàn bộ text trả về được đưa vào summary, các field khác để trống.",
      ],
      confidence: null,
    };
  }
  const checked = vlmJsonSchema.safeParse(parsed);
  if (!checked.success) {
    // JSON parse được nhưng không khớp shape: vẫn lấy summary nếu có.
    const summaryField =
      typeof parsed === "object" && parsed !== null && typeof (parsed as Record<string, unknown>).summary === "string"
        ? ((parsed as Record<string, unknown>).summary as string)
        : null;
    return {
      summary: summaryField ?? (truncated ? FALLBACK_SUMMARY_TRUNCATED : FALLBACK_SUMMARY_SHAPE),
      objects: [],
      ocr_text: "",
      observations: [],
      uncertainties: [
        ...uncertainties,
        truncated ? UNCERTAINTY_TRUNCATED : UNCERTAINTY_SHAPE,
      ],
      confidence: null,
    };
  }
  const v = checked.data;
  const resultUncertainties = [...(v.uncertainties ?? []), ...uncertainties];
  // JSON vá từ text bị cắt dở: nội dung đã trích vẫn dùng được, nhưng phải
  // ghi rõ là có thể thiếu (không im lặng coi như đầy đủ).
  if (truncated) resultUncertainties.push(UNCERTAINTY_TRUNCATED);
  const objects = (v.objects ?? []).map((o) => ({
    label: o.label,
    box: validBox(normalizeBox(o.box ?? null), o.label, resultUncertainties),
    confidence:
      o.confidence === undefined
        ? null
        : validConfidence(o.confidence, resultUncertainties),
  }));
  return {
    summary: v.summary ?? "",
    objects,
    ocr_text: v.ocr_text ?? "",
    observations: v.observations ?? [],
    uncertainties: resultUncertainties,
    confidence: validConfidence(v.confidence ?? null, resultUncertainties),
  };
}

export function promptHash(prompt: string): string {
  return crypto.createHash("sha256").update(prompt).digest("hex").slice(0, 16);
}

export function buildCacheKey(model: string, prompt: string, imageHashes: string[]): string {
  return `${model}:${promptHash(prompt)}:${imageHashes.join("+")}`;
}

// Interface cache phân tích — implement thật là CacheStore (SQLite, src/db.ts).
// Giữ giống LruCache.get/set cũ để ít đụng code gọi; set nhận thêm từng
// thành phần của key để lưu thành cột riêng (tra cứu/invalidate đúng).
export interface AnalysisCache {
  readonly enabled: boolean;
  readonly size: number;
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T, parts: CacheParts): void;
}

export interface VisionServiceDeps {
  vlm: VlmClient;
  queue: VlmQueue;
  imageDeps: ImageInputDeps;
  cache: AnalysisCache;
  assets: import("./assets.js").AssetStore;
  compareLongEdge: number;
}

export interface AskResult {
  result: Omit<VisionResult, "meta">;
  usage: VlmUsage | null;
  elapsedMs: number;
  cached: boolean;
}

export interface AskOptions {
  // Task đang chạy (inspect/ocr/ask/detect/compare) — lưu thành cột cache.
  task?: string;
  // Khóa crop: "" nếu không crop, ngược lại "box:x,y,x,y" hoặc
  // "relative:..." hoặc "crop-of:<parent_asset_id>" — một phần của key
  // theo yêu cầu user (ke-hoach-app.md §3.3). Crop đổi hash ảnh nên key
  // vốn đã khác; cột này để tra cứu/invalidate tường minh.
  cropKey?: string;
}

export class VisionService {
  readonly vlm: VlmClient;
  private readonly queue: VlmQueue;
  readonly imageDeps: ImageInputDeps;
  readonly compareLongEdge: number;
  readonly assets: import("./assets.js").AssetStore;
  private readonly cache: AnalysisCache;

  constructor(deps: VisionServiceDeps) {
    this.vlm = deps.vlm;
    this.queue = deps.queue;
    this.imageDeps = deps.imageDeps;
    this.compareLongEdge = deps.compareLongEdge;
    this.assets = deps.assets;
    this.cache = deps.cache;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  // Một lượt hỏi VLM (có cache). images: ảnh đã resolve (hash = byte đã gửi).
  async ask(
    images: ResolvedImage[],
    prompt: string,
    maxTokens: number,
    opts: AskOptions = {},
  ): Promise<AskResult> {
    const t0 = Date.now();
    const key = buildCacheKey(
      this.vlm.model,
      prompt,
      images.map((i) => i.hash),
    );
    const hit = this.cache.get<{ result: Omit<VisionResult, "meta">; usage: VlmUsage | null }>(key);
    if (hit) {
      return { result: hit.result, usage: hit.usage, elapsedMs: Date.now() - t0, cached: true };
    }
    const raw = await this.queue.run(() =>
      this.vlm.describeImages(
        images.map((i) => i.dataUrl),
        prompt,
        maxTokens,
      ),
    );
    // Debug: VLM_DEBUG=1 ghi text thô VLM trả về ra stderr (tối đa 3000 ký
    // tự) để chẩn đoán lỗi parse/tràn token. Mặc định tắt — không log ảnh.
    if (process.env.VLM_DEBUG === "1") {
      console.error(
        `[vlm-debug] raw (${raw.description.length} chars): ${raw.description.slice(0, 3000)}`,
      );
    }
    const result = parseVisionJson(raw.description);
    this.cache.set(key, { result, usage: raw.usage }, {
      imageSha256: images.map((i) => i.hash).join("+"),
      cropKey: opts.cropKey ?? "",
      task: opts.task ?? "",
      promptHash: promptHash(prompt),
      modelVersion: this.vlm.model,
    });
    return { result, usage: raw.usage, elapsedMs: raw.elapsedMs, cached: false };
  }
}

