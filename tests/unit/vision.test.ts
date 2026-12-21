// Unit: vision (parse JSON, box, confidence) + VisionService.ask (mock VLM).
// Cache LRU cũ (src/cache.ts) đã bỏ — CacheStore (SQLite) test riêng ở db.test.ts.
import { test, expect } from "bun:test";
import { VlmClient } from "../../packages/server/vlm-client.ts";
import {
  buildCacheKey,
  extractJsonObject,
  parseVisionJson,
} from "../../packages/server/vision.ts";
import type { ResolvedImage } from "../../packages/server/image-input.ts";
import { makeService } from "./helpers.ts";

const GOOD_JSON = JSON.stringify({
  summary: "A red square.",
  objects: [{ label: "square", box: { x_min: 10, y_min: 10, x_max: 90, y_max: 90 }, confidence: 0.9 }],
  ocr_text: "",
  observations: ["red"],
  uncertainties: [],
  confidence: 0.86,
});

test("extractJsonObject: JSON trần, fence markdown, text thường", () => {
  expect(extractJsonObject(GOOD_JSON)).toEqual(JSON.parse(GOOD_JSON));
  expect(extractJsonObject("```json\n" + GOOD_JSON + "\n```")).toEqual(JSON.parse(GOOD_JSON));
  expect(extractJsonObject("Here is the result: " + GOOD_JSON + " done")).toEqual(JSON.parse(GOOD_JSON));
  expect(extractJsonObject("no json here")).toBeNull();
  expect(extractJsonObject("{not json")).toBeNull();
});

test("parseVisionJson: JSON đúng → đủ field, box giữ nguyên", () => {
  const r = parseVisionJson(GOOD_JSON);
  expect(r.summary).toBe("A red square.");
  expect(r.objects).toHaveLength(1);
  expect(r.objects[0].box).toEqual({ x_min: 10, y_min: 10, x_max: 90, y_max: 90 });
  expect(r.confidence).toBe(0.86);
  expect(r.uncertainties).toEqual([]);
});

test("parseVisionJson: box dạng mảng [x_min,y_min,x_max,y_max] → chuyển thành object", () => {
  const r = parseVisionJson(
    JSON.stringify({
      summary: "cat",
      objects: [{ label: "cat", box: [0, 0, 672, 756], confidence: 1 }],
      ocr_text: "",
      observations: [],
      uncertainties: [],
      confidence: 0.9,
    }),
  );
  expect(r.objects).toHaveLength(1);
  expect(r.objects[0].box).toEqual({ x_min: 0, y_min: 0, x_max: 672, y_max: 756 });
  expect(r.objects[0].confidence).toBe(1);
  expect(r.summary).toBe("cat");
  expect(r.uncertainties).toEqual([]);
});

test("parseVisionJson: box sai (đảo chiều, ngoài 0–1000) → bỏ tọa độ + ghi uncertainties, không bịa", () => {
  const bad = JSON.stringify({
    summary: "x",
    objects: [
      { label: "a", box: { x_min: 900, y_min: 10, x_max: 100, y_max: 90 } },
      { label: "b", box: { x_min: 0, y_min: 0, x_max: 1001, y_max: 500 } },
      { label: "c", box: null },
    ],
    ocr_text: "",
    observations: [],
    uncertainties: [],
    confidence: 0.5,
  });
  const r = parseVisionJson(bad);
  expect(r.objects[0].box).toBeNull();
  expect(r.objects[1].box).toBeNull();
  expect(r.objects[2].box).toBeNull();
  expect(r.uncertainties.length).toBe(2);
  expect(r.uncertainties[0]).toContain('"a"');
});

test("parseVisionJson: confidence ngoài 0–1 → null + uncertainty; không JSON → summary = text thô", () => {
  const r = parseVisionJson(JSON.stringify({ summary: "s", confidence: 1.5 }));
  expect(r.confidence).toBeNull();
  expect(r.uncertainties.length).toBe(1);
  const r2 = parseVisionJson("just some plain text from the model");
  expect(r2.summary).toBe("just some plain text from the model");
  expect(r2.objects).toEqual([]);
  expect(r2.confidence).toBeNull();
  expect(r2.uncertainties[0]).toContain("không trả JSON");
});

// Chuỗi raw đúng 200 ký tự của Tester (ket-qua-test-app.md §4.1): model trả
// JSON thiếu `]` đóng mảng objects — parser cũ vứt bỏ toàn bộ, fallback đổ
// JSON thô vào summary. Parser mới phải vá được.
const DETECT_RAW_200 =
  '{"summary": "cat", "objects": [{"label": "cat", "box": {"x_min": 0, "y_min": 0, "x_max": 672, "y_max": 672}, "confidence": 1}, "ocr_text": "", "observations": [], "uncertainties": [], "confidence": 1}';

test("extractJsonObject: JSON thiếu ] đóng mảng objects → vá được (F2)", () => {
  const v = extractJsonObject(DETECT_RAW_200) as { objects: unknown[] };
  expect(v).not.toBeNull();
  expect(v.objects).toHaveLength(1);
});

test("parseVisionJson: JSON thiếu ] → objects khôi phục, không uncertainty fallback (F2)", () => {
  const r = parseVisionJson(DETECT_RAW_200);
  expect(r.summary).toBe("cat");
  expect(r.objects).toHaveLength(1);
  expect(r.objects[0]).toEqual({
    label: "cat",
    box: { x_min: 0, y_min: 0, x_max: 672, y_max: 672 },
    confidence: 1,
  });
  expect(r.uncertainties).toEqual([]);
});

// Fixture JSON bị cắt dở ở trần token (dạng e2e-6 crop-inspect): fence mở,
// kết thúc giữa câu, brace/chuỗi chưa đóng.
const TRUNCATED_FIXTURE =
  '```json\n{"summary": "An orange cat close-up.", "objects": [{"label": "cat", "box": {"x_min": 0, "y_min": 0, "x_max": 672, "y_max": 672}, "confidence": 1}], "observations": ["The image shows an orange cat", "The';

test("parseVisionJson: JSON bị cắt dở → uncertainty phân biệt đúng nguyên nhân, summary không chứa fence/JSON thô (F2+F8)", () => {
  const r = parseVisionJson(TRUNCATED_FIXTURE);
  expect(r.summary).toBe("An orange cat close-up.");
  expect(r.objects).toHaveLength(1);
  expect(r.objects[0].box).toEqual({ x_min: 0, y_min: 0, x_max: 672, y_max: 672 });
  expect(r.summary).not.toContain("```");
  expect(r.summary).not.toContain('"objects"');
  expect(r.uncertainties.some((u) => u.includes("cắt dở"))).toBe(true);
});

test("parseVisionJson: JSON sai cú pháp không vá được → summary thân thiện, không đổ JSON thô", () => {
  const r = parseVisionJson('{"summary": "x" "objects": []}');
  expect(r.summary).not.toContain("{");
  expect(r.summary).not.toContain('"objects"');
  expect(r.objects).toEqual([]);
  expect(r.uncertainties.some((u) => u.includes("sai cú pháp"))).toBe(true);
});

test("parseVisionJson: JSON parse được nhưng sai shape → vẫn lấy được summary", () => {
  const r = parseVisionJson('{"summary": "s", "objects": "not-an-array"}');
  expect(r.summary).toBe("s");
  expect(r.objects).toEqual([]);
  expect(r.uncertainties.some((u) => u.includes("không khớp shape"))).toBe(true);
});

test("buildCacheKey: đổi prompt hoặc ảnh hoặc model → khóa khác", () => {
  const a = buildCacheKey("m", "p1", ["h1"]);
  expect(buildCacheKey("m", "p1", ["h1"])).toBe(a);
  expect(buildCacheKey("m", "p2", ["h1"])).not.toBe(a);
  expect(buildCacheKey("m", "p1", ["h2"])).not.toBe(a);
  expect(buildCacheKey("m2", "p1", ["h1"])).not.toBe(a);
});

function fakeImage(hash: string): ResolvedImage {
  return {
    source: "base64",
    dataUrl: "data:image/png;base64,AAAA",
    format: "png",
    bytes: 3,
    width: 4,
    height: 4,
    downscaled: false,
    originalWidth: 4,
    originalHeight: 4,
    hash,
    sourceBytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  };
}

test("VisionService.ask: lần 2 cùng ảnh+prompt → cache hit (cached:true), không gọi VLM nữa", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: GOOD_JSON } }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const { service: svc } = await makeService(fetchImpl, { cacheMaxEntries: 10 });
  const img = fakeImage("abc");
  const r1 = await svc.ask([img], "prompt-1", 512);
  const r2 = await svc.ask([img], "prompt-1", 512);
  const r3 = await svc.ask([img], "prompt-2", 512);
  expect(r1.cached).toBe(false);
  expect(r2.cached).toBe(true);
  expect(r3.cached).toBe(false);
  expect(calls).toBe(2);
  expect(r2.result.summary).toBe("A red square.");
  expect(svc.cacheSize).toBe(2);
});

test("VisionService.ask: cache tắt (0) → luôn gọi VLM", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: GOOD_JSON } }], usage: null }), { status: 200 });
  }) as unknown as typeof fetch;
  const { service: svc } = await makeService(fetchImpl, { cacheMaxEntries: 0 });
  await svc.ask([fakeImage("abc")], "p", 512);
  await svc.ask([fakeImage("abc")], "p", 512);
  expect(calls).toBe(2);
});

test("VisionService.ask: cache bền qua service mới (cùng DB) — khác hẳn LRU cũ", async () => {
  const fetchImpl = (async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: GOOD_JSON } }], usage: null }),
      { status: 200 },
    )) as unknown as typeof fetch;
  const { service: svc, db, assets } = await makeService(fetchImpl, { cacheMaxEntries: 10 });
  await svc.ask([fakeImage("abc")], "p", 512);
  // Service thứ 2 dùng chung db + assets → cache hit dù service mới.
  const { CacheStore } = await import("../../packages/server/db.ts");
  const svc2 = new (await import("../../packages/server/vision.ts")).VisionService({
    vlm: new VlmClient({ baseUrl: "http://h:8080/v1", model: "local-vlm", timeoutMs: 5000 }, fetchImpl),
    queue: new (await import("../../packages/server/vlm-client.ts")).VlmQueue(5),
    imageDeps: { maxBytes: 1000, maxLongEdge: 1280, fetchTimeoutMs: 1000, allowPrivateUrls: false },
    cache: new CacheStore(db, 10),
    assets,
    compareLongEdge: 512,
  });
  const r = await svc2.ask([fakeImage("abc")], "p", 512);
  expect(r.cached).toBe(true);
  expect(r.result.summary).toBe("A red square.");
});
