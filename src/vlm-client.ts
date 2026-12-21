// vlm-client.ts — client HTTP tới llama-server (OpenAI-compatible).
// Shape request đúng bench (vlm-bench.mjs askModel): POST {BASE}/chat/completions,
// {model, messages:[{role:'user', content:[{type:'text'},{type:'image_url', image_url:{url: data-URI}}]}],
//  temperature: 0, max_tokens}. Không retry tự động (ke-hoach.md §4.5).

export class VlmError extends Error {
  constructor(
    message: string,
    public readonly kind:
      | "unreachable"
      | "timeout"
      | "http"
      | "empty"
      | "bad-response"
      | "busy",
  ) {
    super(message);
    this.name = "VlmError";
  }
}

export interface VlmUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface VlmDescribeResult {
  description: string;
  usage: VlmUsage | null;
  elapsedMs: number;
}

export interface VlmClientOptions {
  provider?: "openai-compatible" | "anthropic";
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
}

export function buildChatCompletionsRequest(
  model: string,
  prompt: string,
  imageDataUrls: string[],
  maxTokens: number,
): Record<string, unknown> {
  const content: Record<string, unknown>[] = [{ type: "text", text: prompt }];
  for (const url of imageDataUrls) {
    content.push({ type: "image_url", image_url: { url } });
  }
  return {
    model,
    messages: [{ role: "user", content }],
    temperature: 0,
    max_tokens: maxTokens,
  };
}

export function buildAnthropicMessagesRequest(
  model: string,
  prompt: string,
  imageDataUrls: string[],
  maxTokens: number,
): Record<string, unknown> {
  const content: Record<string, unknown>[] = [];
  for (const dataUrl of imageDataUrls) {
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/i.exec(dataUrl);
    if (!match) {
      throw new VlmError("Anthropic yêu cầu ảnh dạng data URL base64 hợp lệ.", "bad-response");
    }
    content.push({
      type: "image",
      source: { type: "base64", media_type: match[1].toLowerCase(), data: match[2] },
    });
  }
  content.push({ type: "text", text: prompt });
  return { model, max_tokens: maxTokens, temperature: 0, messages: [{ role: "user", content }] };
}

export function parseChatCompletionsResponse(json: unknown): {
  description: string;
  usage: VlmUsage | null;
} {
  if (typeof json !== "object" || json === null) {
    throw new VlmError(
      "VLM trả về JSON không đúng dạng (không phải object) — kiểm tra server có phải llama.cpp server không.",
      "bad-response",
    );
  }
  const data = json as Record<string, unknown>;
  const choices = data.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new VlmError(
      "VLM trả về response thiếu choices — kiểm tra server và thử lại.",
      "bad-response",
    );
  }
  const content = (choices[0] as Record<string, unknown>)?.message;
  const text =
    typeof content === "object" && content !== null
      ? (content as Record<string, unknown>).content
      : undefined;
  if (typeof text !== "string" || text.trim() === "") {
    throw new VlmError(
      "VLM trả về nội dung rỗng — thử lại với ảnh khác hoặc kiểm tra server.",
      "empty",
    );
  }
  let usage: VlmUsage | null = null;
  const rawUsage = data.usage;
  if (typeof rawUsage === "object" && rawUsage !== null) {
    const u = rawUsage as Record<string, unknown>;
    if (
      typeof u.prompt_tokens === "number" &&
      typeof u.completion_tokens === "number" &&
      typeof u.total_tokens === "number"
    ) {
      usage = {
        prompt_tokens: u.prompt_tokens,
        completion_tokens: u.completion_tokens,
        total_tokens: u.total_tokens,
      };
    }
  }
  return { description: text.trim(), usage };
}

export function parseAnthropicMessagesResponse(json: unknown): {
  description: string;
  usage: VlmUsage | null;
} {
  if (typeof json !== "object" || json === null) {
    throw new VlmError("Anthropic trả về JSON không đúng dạng.", "bad-response");
  }
  const data = json as Record<string, unknown>;
  const content = data.content;
  const text = Array.isArray(content)
    ? content
        .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
        .filter((item) => item.type === "text" && typeof item.text === "string")
        .map((item) => item.text as string)
        .join("\n")
    : "";
  if (!text.trim()) throw new VlmError("Anthropic trả về nội dung rỗng.", "empty");
  const rawUsage = data.usage;
  let usage: VlmUsage | null = null;
  if (typeof rawUsage === "object" && rawUsage !== null) {
    const u = rawUsage as Record<string, unknown>;
    if (typeof u.input_tokens === "number" && typeof u.output_tokens === "number") {
      usage = {
        prompt_tokens: u.input_tokens,
        completion_tokens: u.output_tokens,
        total_tokens: u.input_tokens + u.output_tokens,
      };
    }
  }
  return { description: text.trim(), usage };
}

export class VlmClient {
  readonly provider: "openai-compatible" | "anthropic";
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: VlmClientOptions, fetchImpl: typeof fetch = fetch) {
    this.provider = options.provider ?? "openai-compatible";
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  async describeImage(
    imageDataUrl: string,
    prompt: string,
    maxTokens: number,
  ): Promise<VlmDescribeResult> {
    return this.describeImages([imageDataUrl], prompt, maxTokens);
  }

  // Một request có thể mang 0..n ảnh (0 = chỉ text; n > 1 = so sánh nhiều ảnh).
  // llama.cpp server có chấp nhận nhiều ảnh hay không phải kiểm chứng thực nghiệm
  // (xem thay-doi.md) — caller (compare_images) tự fallback khi server từ chối.
  async describeImages(
    imageDataUrls: string[],
    prompt: string,
    maxTokens: number,
  ): Promise<VlmDescribeResult> {
    const t0 = Date.now();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) {
      if (this.provider === "anthropic") headers["x-api-key"] = this.apiKey;
      else headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (this.provider === "anthropic") headers["anthropic-version"] = "2023-06-01";
    const endpoint = this.provider === "anthropic"
      ? `${this.baseUrl}${this.baseUrl.endsWith("/v1") ? "/messages" : "/v1/messages"}`
      : `${this.baseUrl}/chat/completions`;
    const body = this.provider === "anthropic"
      ? buildAnthropicMessagesRequest(this.model, prompt, imageDataUrls, maxTokens)
      : buildChatCompletionsRequest(this.model, prompt, imageDataUrls, maxTokens);
    let res: Response;
    try {
      res = await this.fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(
          body,
        ),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const elapsedMs = Date.now() - t0;
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new VlmError(
          `VLM không trả lời sau ${Math.round(this.timeoutMs / 1000)}s — kiểm tra VLM_BASE_URL (${this.baseUrl}) và server có chạy không (GET ${this.baseUrl}/health).`,
          "timeout",
        );
      }
      throw new VlmError(
        `Không tới được VLM tại ${this.baseUrl} (${err instanceof Error ? err.message : String(err)}) — kiểm tra VLM_BASE_URL và server có chạy không (GET ${this.baseUrl}/health).`,
        "unreachable",
      );
    }
    const elapsedMs = Date.now() - t0;
    if (!res.ok) {
      const snippet = (await res.text().catch(() => "")).slice(0, 300);
      throw new VlmError(
        `VLM trả HTTP ${res.status} — kiểm tra VLM_BASE_URL và server (GET ${this.baseUrl}/health)${snippet ? `: ${snippet}` : ""}.`,
        "http",
      );
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new VlmError(
        "VLM trả về nội dung không phải JSON — kiểm tra server có phải llama.cpp server không.",
        "bad-response",
      );
    }
    const { description, usage } = this.provider === "anthropic"
      ? parseAnthropicMessagesResponse(json)
      : parseChatCompletionsResponse(json);
    return { description, usage, elapsedMs };
  }
}

// VlmQueue — serialize các lượt gọi VLM (llama.cpp CPU xử lý gần như tuần tự).
// Tối đa maxQueued lượt chờ; quá thì lỗi "VLM đang bận" thay vì xếp chồng.
export class VlmQueue {
  private tail: Promise<void> = Promise.resolve();
  private queued = 0;

  constructor(private readonly maxQueued: number = 5) {}

  get waiting(): number {
    return this.queued;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.queued >= this.maxQueued) {
      throw new VlmError(
        `VLM đang bận (${this.maxQueued} lượt đang chờ) — thử lại sau ít giây.`,
        "busy",
      );
    }
    this.queued++;
    const result = this.tail.then(() => {
      this.queued--;
      return fn();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
