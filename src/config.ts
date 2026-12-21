// Đọc và validate cấu hình từ biến môi trường.

import path from "node:path";

export type McpTransport = "stdio" | "streamable-http";
export type VlmProvider = "openai-compatible" | "anthropic";

export interface VlmVisionConfig {
  vlmProvider: VlmProvider;
  vlmBaseUrl: string;
  vlmModel: string;
  vlmApiKey: string | undefined;
  vlmTimeoutMs: number;
  vlmMaxImageBytes: number;
  vlmMaxLongEdge: number;
  vlmCompareLongEdge: number;
  vlmQueueMax: number;
  vlmFetchTimeoutMs: number;
  vlmCacheMaxEntries: number;
  allowPrivateImageUrl: boolean;
  mcpTransport: McpTransport;
  mcpHttpHost: string;
  mcpHttpPort: number;
// Thư mục dữ liệu mặc định là ./data của thư mục chạy server.
  dataDir: string;
  assetDir: string;
// HTTP bind ngoài loopback phải có bearer token.
  mcpHttpToken: string | undefined;
}

export class ConfigError extends Error {}

function parseIntEnv(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(
      `${name} phải là số nguyên trong [${min}, ${max}], nhận được: ${JSON.stringify(raw)}`,
    );
  }
  return n;
}

function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === "") return fallback;
  if (raw === "1" || raw.toLowerCase() === "true") return true;
  if (raw === "0" || raw.toLowerCase() === "false") return false;
  throw new ConfigError(`biến boolean không hợp lệ: ${JSON.stringify(raw)} (dùng 1/0 hoặc true/false)`);
}

export function loadConfig(env: Record<string, string | undefined>): VlmVisionConfig {
  const providerRaw = (env.VLM_PROVIDER ?? "openai-compatible").trim().toLowerCase();
  if (providerRaw !== "openai-compatible" && providerRaw !== "anthropic") {
    throw new ConfigError(`VLM_PROVIDER phải là "openai-compatible" hoặc "anthropic", nhận được: ${JSON.stringify(env.VLM_PROVIDER)}`);
  }
  const rawBase = (env.VLM_BASE_URL ?? "").trim();
  if (!rawBase) {
    throw new ConfigError(
      "VLM_BASE_URL chưa đặt — đặt base URL của llama-server đang host Qwen2.5-VL, vd VLM_BASE_URL=http://<host>:8080/v1 (bao gồm /v1).",
    );
  }
  let baseUrl: string;
  try {
    const u = new URL(rawBase);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new ConfigError(`VLM_BASE_URL phải bắt đầu bằng http:// hoặc https://, nhận được: ${rawBase}`);
    }
    baseUrl = u.toString().replace(/\/+$/, "");
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    throw new ConfigError(`VLM_BASE_URL không phải URL hợp lệ: ${rawBase}`);
  }

  const transportRaw = (env.MCP_TRANSPORT ?? "stdio").trim().toLowerCase();
  if (transportRaw !== "stdio" && transportRaw !== "streamable-http") {
    throw new ConfigError(`MCP_TRANSPORT phải là "stdio" hoặc "streamable-http", nhận được: ${JSON.stringify(env.MCP_TRANSPORT)}`);
  }

  const dataDir = path.resolve((env.DATA_DIR ?? "./data").trim() || "./data");
  const assetDir = path.resolve((env.ASSET_DIR ?? "").trim() || path.join(dataDir, "assets"));

  return {
    vlmProvider: providerRaw as VlmProvider,
    vlmBaseUrl: baseUrl,
    vlmModel: (env.VLM_MODEL ?? "local-vlm").trim() || "local-vlm",
    vlmApiKey: (env.VLM_API_KEY ?? "").trim() || undefined,
// Timeout mặc định đủ lớn cho VLM chạy trên CPU; có thể ghi đè qua env.
    vlmTimeoutMs: parseIntEnv(env.VLM_TIMEOUT_MS, "VLM_TIMEOUT_MS", 300_000, 1_000, 600_000),
    vlmMaxImageBytes: parseIntEnv(env.VLM_MAX_IMAGE_BYTES, "VLM_MAX_IMAGE_BYTES", 10_485_760, 1_024, 100_663_296),
// Giới hạn cạnh ảnh mặc định để giữ request trong context của VLM.
    vlmMaxLongEdge: parseIntEnv(env.VLM_MAX_LONG_EDGE, "VLM_MAX_LONG_EDGE", 768, 256, 4096),
// Compare dùng cạnh nhỏ hơn cho mỗi ảnh để giảm kích thước request.
    vlmCompareLongEdge: parseIntEnv(env.VLM_COMPARE_LONG_EDGE, "VLM_COMPARE_LONG_EDGE", 512, 256, 1024),
    vlmQueueMax: parseIntEnv(env.VLM_QUEUE_MAX, "VLM_QUEUE_MAX", 5, 1, 20),
    vlmFetchTimeoutMs: parseIntEnv(env.VLM_FETCH_TIMEOUT_MS, "VLM_FETCH_TIMEOUT_MS", 30_000, 1_000, 120_000),
// Giới hạn cache SQLite mặc định là 500 hàng.
    vlmCacheMaxEntries: parseIntEnv(env.VLM_CACHE_MAX_ENTRIES, "VLM_CACHE_MAX_ENTRIES", 500, 0, 1000),
    allowPrivateImageUrl: parseBoolEnv(env.ALLOW_PRIVATE_IMAGE_URL, false),
    mcpTransport: transportRaw as McpTransport,
    mcpHttpHost: (env.MCP_HTTP_HOST ?? "127.0.0.1").trim() || "127.0.0.1",
    mcpHttpPort: parseIntEnv(env.MCP_HTTP_PORT, "MCP_HTTP_PORT", 18082, 1, 65535),
    dataDir,
    assetDir,
    mcpHttpToken: (env.MCP_HTTP_TOKEN ?? "").trim() || undefined,
  };
}

export function loadConfigFromProcess(): VlmVisionConfig {
  return loadConfig(process.env);
}
