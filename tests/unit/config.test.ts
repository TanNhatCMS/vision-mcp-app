// Unit: config — env parsing (không cần VLM, không cần mạng).
import { test, expect } from "bun:test";
import { loadConfig, ConfigError } from "../../packages/server/config.ts";

const base = { VLM_BASE_URL: "http://host.example:8080/v1" };

test("loadConfig: mặc định đúng kế hoạch", () => {
  const c = loadConfig(base);
  expect(c.vlmProvider).toBe("openai-compatible");
  expect(c.vlmBaseUrl).toBe("http://host.example:8080/v1");
  expect(c.vlmModel).toBe("local-vlm");
  expect(c.vlmApiKey).toBeUndefined();
  expect(c.vlmTimeoutMs).toBe(300_000);
  expect(c.vlmMaxImageBytes).toBe(10_485_760);
  expect(c.vlmMaxLongEdge).toBe(768);
  expect(c.vlmCompareLongEdge).toBe(512);
  expect(c.vlmQueueMax).toBe(5);
  expect(c.vlmFetchTimeoutMs).toBe(30_000);
  expect(c.vlmCacheMaxEntries).toBe(500);
  expect(c.allowPrivateImageUrl).toBe(false);
  expect(c.mcpTransport).toBe("stdio");
  expect(c.mcpHttpHost).toBe("127.0.0.1");
  expect(c.mcpHttpPort).toBe(18082);
  expect(c.dataDir.endsWith("data")).toBe(true);
  expect(c.assetDir.endsWith("assets")).toBe(true);
  expect(c.mcpHttpToken).toBeUndefined();
});

test("loadConfig: thiếu VLM_BASE_URL → lỗi rõ ràng", () => {
  expect(() => loadConfig({})).toThrow(ConfigError);
  expect(() => loadConfig({})).toThrow("VLM_BASE_URL");
});

test("loadConfig: VLM_BASE_URL sai scheme → lỗi", () => {
  expect(() => loadConfig({ VLM_BASE_URL: "ftp://x/y" })).toThrow("http");
});

test("loadConfig: trailing slash bị cắt, env ghi đè có hiệu lực", () => {
  const c = loadConfig({
    ...base,
    VLM_BASE_URL: "http://h:8080/v1///",
    VLM_MODEL: "qwen",
    VLM_TIMEOUT_MS: "5000",
    VLM_CACHE_MAX_ENTRIES: "0",
    VLM_API_KEY: "k",
    MCP_TRANSPORT: "streamable-http",
    MCP_HTTP_PORT: "18099",
    ALLOW_PRIVATE_IMAGE_URL: "1",
  });
  expect(c.vlmBaseUrl).toBe("http://h:8080/v1");
  expect(c.vlmModel).toBe("qwen");
  expect(c.vlmTimeoutMs).toBe(5000);
  expect(c.vlmCacheMaxEntries).toBe(0);
  expect(c.vlmApiKey).toBe("k");
  expect(c.mcpTransport).toBe("streamable-http");
  expect(c.mcpHttpPort).toBe(18099);
  expect(c.allowPrivateImageUrl).toBe(true);
});

test("loadConfig: hỗ trợ provider Anthropic", () => {
  const c = loadConfig({ ...base, VLM_PROVIDER: "anthropic" });
  expect(c.vlmProvider).toBe("anthropic");
});

test("loadConfig: provider không hỗ trợ → lỗi", () => {
  expect(() => loadConfig({ ...base, VLM_PROVIDER: "gemini-native" })).toThrow("VLM_PROVIDER");
});

test("loadConfig: số ngoài khoảng → lỗi", () => {
  expect(() => loadConfig({ ...base, VLM_TIMEOUT_MS: "10" })).toThrow("VLM_TIMEOUT_MS");
  expect(() => loadConfig({ ...base, VLM_CACHE_MAX_ENTRIES: "1001" })).toThrow("VLM_CACHE_MAX_ENTRIES");
  expect(() => loadConfig({ ...base, MCP_TRANSPORT: "sse" })).toThrow("MCP_TRANSPORT");
});
