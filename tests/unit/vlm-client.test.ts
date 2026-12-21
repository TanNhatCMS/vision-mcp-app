// Unit: vlm-client — build request / parse response / queue (mock fetch, không cần VLM).
import { test, expect } from "bun:test";
import {
  VlmClient,
  VlmError,
  VlmQueue,
  buildChatCompletionsRequest,
  buildAnthropicMessagesRequest,
  parseAnthropicMessagesResponse,
  parseChatCompletionsResponse,
} from "../../packages/server/vlm-client.ts";

function chatJson(content: string, usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }) {
  return {
    choices: [{ message: { content } }],
    usage: usage ?? { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function mockFetch(ok: boolean, status: number, json: unknown): typeof fetch {
  return (async () => {
    if (!ok) return new Response(JSON.stringify(json), { status });
    return new Response(JSON.stringify(json), { status: 200 });
  }) as unknown as typeof fetch;
}

test("buildChatCompletionsRequest: đúng shape bench, hỗ trợ 0..n ảnh", () => {
  const req = buildChatCompletionsRequest("local-vlm", "hi", ["data:image/png;base64,AAA", "data:image/png;base64,BBB"], 512);
  expect(req.model).toBe("local-vlm");
  expect(req.temperature).toBe(0);
  expect(req.max_tokens).toBe(512);
  const content = (req.messages as Record<string, unknown>[])[0].content as Record<string, unknown>[];
  expect(content[0]).toEqual({ type: "text", text: "hi" });
  expect(content.length).toBe(3);
  expect((content[1].image_url as Record<string, unknown>).url).toBe("data:image/png;base64,AAA");
  const textOnly = buildChatCompletionsRequest("local-vlm", "hi", [], 64);
  expect(((textOnly.messages as Record<string, unknown>[])[0].content as unknown[]).length).toBe(1);
});

test("parseChatCompletionsResponse: content thường + usage", () => {
  const { description, usage } = parseChatCompletionsResponse(chatJson("hello"));
  expect(description).toBe("hello");
  expect(usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
});

test("parseChatCompletionsResponse: content rỗng / thiếu choices → lỗi", () => {
  expect(() => parseChatCompletionsResponse(chatJson("   "))).toThrow("rỗng");
  expect(() => parseChatCompletionsResponse({})).toThrow("choices");
  expect(() => parseChatCompletionsResponse(null)).toThrow("không đúng dạng");
});

test("Anthropic native: tạo request ảnh base64 và parse usage", () => {
  const req = buildAnthropicMessagesRequest("claude-3-5-sonnet", "mô tả", ["data:image/png;base64,AAA"], 256);
  expect(req.max_tokens).toBe(256);
  const content = (req.messages as Record<string, unknown>[])[0].content as Record<string, unknown>[];
  expect(content[0].type).toBe("image");
  expect((content[0].source as Record<string, unknown>).media_type).toBe("image/png");
  const parsed = parseAnthropicMessagesResponse({
    content: [{ type: "text", text: "một con mèo" }],
    usage: { input_tokens: 11, output_tokens: 7 },
  });
  expect(parsed.description).toBe("một con mèo");
  expect(parsed.usage?.total_tokens).toBe(18);
});

test("VlmClient Anthropic: dùng x-api-key và /v1/messages", async () => {
  let capturedUrl = "";
  let capturedHeaders: HeadersInit | undefined;
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedHeaders = init?.headers;
    return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const client = new VlmClient({ provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude", apiKey: "secret", timeoutMs: 5000 }, fetchImpl);
  expect((await client.describeImage("data:image/jpeg;base64,AAA", "p", 32)).description).toBe("ok");
  expect(capturedUrl).toBe("https://api.anthropic.com/v1/messages");
  expect(new Headers(capturedHeaders).get("x-api-key")).toBe("secret");
});

test("VlmClient.describeImages: thành công trả description + usage + elapsed", async () => {
  const client = new VlmClient(
    { baseUrl: "http://h:8080/v1", model: "local-vlm", timeoutMs: 5000 },
    mockFetch(true, 200, chatJson("a cat")),
  );
  const r = await client.describeImages(["data:image/png;base64,AAA"], "p", 512);
  expect(r.description).toBe("a cat");
  expect(r.usage?.total_tokens).toBe(15);
  expect(r.elapsedMs).toBeGreaterThanOrEqual(0);
});

test("VlmClient: HTTP 400 → VlmError kind http, có hướng hành động", async () => {
  const client = new VlmClient(
    { baseUrl: "http://h:8080/v1", model: "local-vlm", timeoutMs: 5000 },
    mockFetch(false, 400, { error: "bad" }),
  );
  let caught: unknown;
  try {
    await client.describeImages(["data:image/png;base64,AAA"], "p", 512);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(VlmError);
  expect((caught as VlmError).kind).toBe("http");
  expect((caught as Error).message).toContain("HTTP 400");
  expect((caught as Error).message).toContain("/health");
});

test("VlmClient: fetch throw (không tới được) → kind unreachable", async () => {
  const failing = (async () => {
    throw new Error("connect ECONNREFUSED");
  }) as unknown as typeof fetch;
  const client = new VlmClient({ baseUrl: "http://h:8080/v1", model: "local-vlm", timeoutMs: 5000 }, failing);
  let caught: unknown;
  try {
    await client.describeImages(["data:image/png;base64,AAA"], "p", 512);
  } catch (e) {
    caught = e;
  }
  expect((caught as VlmError).kind).toBe("unreachable");
});

test("VlmQueue: 2 lượt đồng thời chạy nối tiếp, không song song", async () => {
  const q = new VlmQueue(5);
  const order: string[] = [];
  const slow = async (name: string) => {
    order.push(`${name}-start`);
    await new Promise((r) => setTimeout(r, 30));
    order.push(`${name}-end`);
    return name;
  };
  const [a, b] = await Promise.all([q.run(() => slow("a")), q.run(() => slow("b"))]);
  expect([a, b]).toEqual(["a", "b"]);
  expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);
});

test("VlmQueue: hàng đợi đầy → lỗi busy, không xếp chồng", async () => {
  const q = new VlmQueue(1);
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const first = q.run(() => gate);
  await Promise.resolve(); // để lượt đầu chuyển sang running (queued--), lượt 2 mới vào hàng đợi
  const second = q.run(async () => "second");
  let busy: unknown;
  try {
    await q.run(async () => "third");
  } catch (e) {
    busy = e;
  }
  expect((busy as VlmError).kind).toBe("busy");
  release();
  await first;
  expect(await second).toBe("second");
});
