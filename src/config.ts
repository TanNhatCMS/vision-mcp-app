// config.ts — đọc + validate env cho vlm-vision.
// VLM_BASE_URL bắt buộc (không mặc định, không hardcode host).
// Mọi giá trị khác có mặc định theo ke-hoach.md §4.4.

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
  // Thư mục dữ liệu (SQLite vision.db + assets). Mặc định ./data tính từ
  // thư mục làm việc khi chạy server.
  dataDir: string;
  assetDir: string;
  // Bearer token bắt buộc khi streamable-http bind ngoài loopback (§3.3).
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
    // Mặc định 300s (không phải 120s): đo thật 27/11 — ảnh 768px cần 1658
    // token prompt, prefill trên CPU flex ~14 token/s ≈ 118s, chưa kể
    // generation; 120s timeout làm mọi lượt ảnh thật đều chết giữa chừng.
    // Bench gốc cũng dùng 300s. Host mạnh hơn thì hạ qua env.
    vlmTimeoutMs: parseIntEnv(env.VLM_TIMEOUT_MS, "VLM_TIMEOUT_MS", 300_000, 1_000, 600_000),
    vlmMaxImageBytes: parseIntEnv(env.VLM_MAX_IMAGE_BYTES, "VLM_MAX_IMAGE_BYTES", 10_485_760, 1_024, 100_663_296),
    // Mặc định 768 (không phải 1280): đo thật 27/11 — ảnh 1280px cần 2394–4476
    // token, vượt context -c 2048 của llama-server bench; 768px ≈ 750 token ảnh
    // + prompt + max_tokens vừa trong 2048. Host chạy -c lớn hơn thì nới qua env.
    vlmMaxLongEdge: parseIntEnv(env.VLM_MAX_LONG_EDGE, "VLM_MAX_LONG_EDGE", 768, 256, 4096),
    // Cạnh dài nhất cho MỖI ảnh của compare_images (mặc định 512, nhỏ hơn
    // 768): đo thật 27/11 — 2 ảnh 768px cần prefill ~1800 token, tốc độ
    // prefill tụt còn ~5,9 token/s khi prompt dài → vượt timeout 300s trước
    // khi sinh xong. 2 ảnh 512px ≈ 670 token ảnh + prompt ≈ 900 token,
    // prefill ~70s, vừa 300s. So sánh tổng quan không cần chi tiết 768px.
    vlmCompareLongEdge: parseIntEnv(env.VLM_COMPARE_LONG_EDGE, "VLM_COMPARE_LONG_EDGE", 512, 256, 1024),
    vlmQueueMax: parseIntEnv(env.VLM_QUEUE_MAX, "VLM_QUEUE_MAX", 5, 1, 20),
    vlmFetchTimeoutMs: parseIntEnv(env.VLM_FETCH_TIMEOUT_MS, "VLM_FETCH_TIMEOUT_MS", 30_000, 1_000, 120_000),
    // Mặc định 500 hàng SQLite (ke-hoach-app.md §3.3) thay cho 100 entry
    // in-memory cũ — cache bền qua restart nên giữ được nhiều hơn.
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
