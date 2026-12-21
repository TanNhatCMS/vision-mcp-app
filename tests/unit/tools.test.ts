// Unit: tool handler vision_* — exactly-one, compare fallback/multi-image,
// asset_id, crop flow (mock VLM).
import { test, expect } from "bun:test";
import sharp from "sharp";
import { handleVisionInspect } from "../../packages/server/tools/vision-inspect.ts";
import { handleVisionCompare } from "../../packages/server/tools/vision-compare.ts";
import { handleCreateCrop } from "../../packages/server/tools/create-crop.ts";
import { makeService } from "./helpers.ts";

async function redPngB64(w: number, h: number): Promise<string> {
  const buf = await sharp({
    create: { width: w, height: h, channels: 3, background: { r: 255, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
  return buf.toString("base64");
}

function chatResponse(content: string) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { status: 200 },
  );
}

const INSPECT_JSON = JSON.stringify({
  summary: "A red square.",
  objects: [],
  ocr_text: "",
  observations: [],
  uncertainties: [],
  confidence: 0.9,
});

const COMPARE_JSON = JSON.stringify({
  summary: "Both images show a red square; they are identical.",
  objects: [],
  ocr_text: "",
  observations: ["Same color", "Same size"],
  uncertainties: [],
  confidence: 0.95,
});

test("handleVisionInspect: 0 nguồn và 2 nguồn đều lỗi (fail-closed)", async () => {
  const { service: svc } = await makeService(
    (async () => chatResponse(INSPECT_JSON)) as unknown as typeof fetch,
  );
  await expect(handleVisionInspect(svc, { max_tokens: 512 })).rejects.toThrow("đúng 1");
  const b64 = await redPngB64(8, 8);
  await expect(
    handleVisionInspect(svc, { image_base64: b64, image_path: "/tmp/x.png", max_tokens: 512 }),
  ).rejects.toThrow("đúng 1");
});

test("handleVisionInspect: asset_id + image_* cùng lúc → lỗi (đúng 1 nguồn)", async () => {
  const { service: svc } = await makeService(
    (async () => chatResponse(INSPECT_JSON)) as unknown as typeof fetch,
  );
  const b64 = await redPngB64(8, 8);
  await expect(
    handleVisionInspect(svc, { asset_id: "img_aaaa", image_base64: b64, max_tokens: 512 }),
  ).rejects.toThrow("không đưa thêm");
});

test("handleVisionInspect: asset_id không tồn tại → lỗi rõ ràng", async () => {
  const { service: svc } = await makeService(
    (async () => chatResponse(INSPECT_JSON)) as unknown as typeof fetch,
  );
  await expect(handleVisionInspect(svc, { asset_id: "img_khongco", max_tokens: 512 })).rejects.toThrow(
    "không tồn tại",
  );
});

test("handleVisionInspect: thành công → summary + asset_id + meta đầy đủ, cached=false", async () => {
  const { service: svc } = await makeService(
    (async () => chatResponse(INSPECT_JSON)) as unknown as typeof fetch,
  );
  const b64 = await redPngB64(8, 8);
  const out = await handleVisionInspect(svc, { image_base64: b64, max_tokens: 512 });
  expect(out.summary).toBe("A red square.");
  expect(out.confidence).toBe(0.9);
  expect(out.task).toBe("inspect");
  expect(out.asset_id).toMatch(/^img_/);
  expect(out.meta.model).toBe("local-vlm");
  expect(out.meta.cached).toBe(false);
  expect(out.meta.usage?.total_tokens).toBe(15);
  expect(out.meta.image.format).toBe("png");
  // Gọi lại bằng asset_id → cache hit (không gọi VLM nữa), cùng asset_id.
  const out2 = await handleVisionInspect(svc, { asset_id: out.asset_id, max_tokens: 512 });
  expect(out2.meta.cached).toBe(true);
  expect(out2.asset_id).toBe(out.asset_id);
  expect(out2.summary).toBe("A red square.");
});

test("handleVisionCompare: multi-image thành công → comparison_method=multi-image", async () => {
  let seenImages = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    seenImages = body.messages[0].content.filter((c: Record<string, unknown>) => c.type === "image_url").length;
    return chatResponse(COMPARE_JSON);
  }) as unknown as typeof fetch;
  const { service: svc } = await makeService(fetchImpl);
  const b64a = await redPngB64(8, 8);
  const b64b = await redPngB64(16, 16); // ảnh khác (hash khác) để lượt mô tả thứ 2 không dính cache
  const out = await handleVisionCompare(svc, {
    image1_base64: b64a,
    image2_base64: b64b,
    max_tokens: 512,
  });
  expect(seenImages).toBe(2);
  expect(out.meta.comparison_method).toBe("multi-image");
  expect(out.summary).toContain("identical");
  expect(out.observations).toContain("Same color");
  expect(out.task).toBe("compare");
});

test("handleVisionCompare: server từ chối multi-image (HTTP 400) → fallback describe-then-compare, có ghi chú", async () => {
  const calls: number[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const nImages = body.messages[0].content.filter((c: Record<string, unknown>) => c.type === "image_url").length;
    calls.push(nImages);
    if (nImages === 2) {
      return new Response(JSON.stringify({ error: "multiple images not supported" }), { status: 400 });
    }
    if (nImages === 0) return chatResponse(COMPARE_JSON);
    return chatResponse(INSPECT_JSON);
  }) as unknown as typeof fetch;
  const { service: svc } = await makeService(fetchImpl);
  const b64a = await redPngB64(8, 8);
  const b64b = await redPngB64(16, 16); // ảnh khác (hash khác) để lượt mô tả thứ 2 không dính cache
  const out = await handleVisionCompare(svc, {
    image1_base64: b64a,
    image2_base64: b64b,
    max_tokens: 512,
  });
  expect(calls).toEqual([2, 1, 1, 0]);
  expect(out.meta.comparison_method).toBe("describe-then-compare");
  expect(out.uncertainties.some((u) => u.includes("describe-then-compare"))).toBe(true);
});

test("handleVisionCompare: VLM chết (unreachable) → lỗi luôn, không fallback", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    throw new Error("connect ECONNREFUSED");
  }) as unknown as typeof fetch;
  const { service: svc } = await makeService(fetchImpl);
  const b64 = await redPngB64(8, 8);
  await expect(
    handleVisionCompare(svc, { image1_base64: b64, image2_base64: b64, max_tokens: 512 }),
  ).rejects.toThrow("Không tới được VLM");
  expect(calls).toBe(1);
});

test("handleVisionCompare: prompt gửi VLM KHÔNG yêu cầu field objects (fix cắt JSON)", async () => {
  let seenPrompt = "";
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const textPart = body.messages[0].content.find((c: Record<string, unknown>) => c.type === "text");
    seenPrompt = String(textPart?.text ?? "");
    return chatResponse(COMPARE_JSON);
  }) as unknown as typeof fetch;
  const { service: svc } = await makeService(fetchImpl);
  const b64a = await redPngB64(8, 8);
  const b64b = await redPngB64(16, 16);
  await handleVisionCompare(svc, { image1_base64: b64a, image2_base64: b64b, max_tokens: 768 });
  expect(seenPrompt).not.toContain('"objects"');
  expect(seenPrompt).toContain('"summary"');
  expect(seenPrompt).toContain('"observations"');
});

test("CROP_INSPECT_PROMPT dặn summary ngắn 2–3 câu (fix cắt JSON)", async () => {
  const { CROP_INSPECT_PROMPT } = await import("../../packages/server/tools/vision-inspect.ts");
  expect(CROP_INSPECT_PROMPT).toContain("2–3 sentences");
});

test("create_crop + vision_inspect asset crop: crop hợp lệ → ảnh crop 50x50", async () => {
  const { service: svc } = await makeService(
    (async () => chatResponse(INSPECT_JSON)) as unknown as typeof fetch,
  );
  const b64 = await redPngB64(100, 100);
  const first = await handleVisionInspect(svc, { image_base64: b64, max_tokens: 512 });
  const crop = await handleCreateCrop(svc, {
    asset_id: first.asset_id,
    box: { x_min: 0, y_min: 0, x_max: 500, y_max: 500 },
  });
  expect(crop.parent_asset_id).toBe(first.asset_id);
  expect(crop.asset_id).not.toBe(first.asset_id);
  expect(crop.width).toBe(50);
  expect(crop.height).toBe(50);
  // Phân tích asset crop bằng vision_inspect → ảnh là vùng crop 50x50
  // (box nằm trong response của create_crop, không cần meta.crop nữa —
  // crop_and_inspect cũ gộp 2 bước nên mới có meta.crop).
  const out = await handleVisionInspect(svc, { asset_id: crop.asset_id, max_tokens: 512 });
  expect(out.meta.image.width).toBe(50);
  expect(out.meta.image.height).toBe(50);
  expect(out.summary).toBe("A red square.");
});
