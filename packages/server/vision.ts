import type { AssetStore } from './assets'
import type { CacheParts } from './db'
import type { ImageInputDeps, ResolvedImage } from './image-input'
import { parseVisionJson, type VisionResult } from './vision-result'
import type { VlmClient, VlmQueue, VlmUsage } from './vlm-client'

export {
  extractJsonObject,
  extractJsonObjectDetailed,
  parseVisionJson,
  visionResultSchema,
  type JsonExtract,
  type VisionResult,
} from './vision-result'

export const COORD_SYSTEM =
  'Bounding box dùng hệ tọa độ 0–1000 (gốc trên-trái, x tăng sang phải, y tăng xuống dưới); ' +
  'x_min/y_min/x_max/y_max là số nguyên 0–1000.'

export const JSON_INSTRUCTION =
  'Respond with ONLY a JSON object (no markdown fences, no extra text) with this exact shape: ' +
  '{"summary": string, "objects": [{"label": string, "box": {"x_min": int, "y_min": int, "x_max": int, "y_max": int} | null, "confidence": number 0-1 or null}], ' +
  '"ocr_text": string, "observations": [string], "uncertainties": [string], "confidence": number 0-1 or null}. ' +
  'Use an empty string, empty array, or null for fields that do not apply. ' +
  'confidence is your own self-assessed confidence (0-1), not a measured value. ' +
  "If you are unsure about an object's bounding box, return box null for that object instead of guessing coordinates."

// Compare không yêu cầu objects để giảm kích thước response.
export const COMPARE_JSON_INSTRUCTION =
  'Respond with ONLY a JSON object (no markdown fences, no extra text) with this exact shape: ' +
  '{"summary": string, "ocr_text": string, "observations": [string], "uncertainties": [string], "confidence": number 0-1 or null}. ' +
  'Use an empty string, empty array, or null for fields that do not apply. ' +
  'confidence is your own self-assessed confidence (0-1), not a measured value.'

export function promptHash(prompt: string): string {
  return new Bun.CryptoHasher('sha256').update(prompt).digest('hex').slice(0, 16)
}

export function buildCacheKey(model: string, prompt: string, imageHashes: string[]): string {
  return `${model}:${promptHash(prompt)}:${imageHashes.join('+')}`
}

export interface AnalysisCache {
  readonly enabled: boolean
  readonly size: number
  get<T>(key: string): T | undefined
  set<T>(key: string, value: T, parts: CacheParts): void
}

export interface VisionServiceDeps {
  vlm: VlmClient
  queue: VlmQueue
  imageDeps: ImageInputDeps
  cache: AnalysisCache
  assets: AssetStore
  compareLongEdge: number
}

export interface AskResult {
  result: Omit<VisionResult, 'meta'>
  usage: VlmUsage | null
  elapsedMs: number
  cached: boolean
}

export interface AskOptions {
  // Task đang chạy (inspect/ocr/ask/detect/compare) — lưu thành cột cache.
  task?: string
  // Crop key dùng để tra cứu và invalidate cache rõ ràng.
  cropKey?: string
}

export class VisionService {
  readonly vlm: VlmClient
  private readonly queue: VlmQueue
  readonly imageDeps: ImageInputDeps
  readonly compareLongEdge: number
  readonly assets: AssetStore
  private readonly cache: AnalysisCache

  constructor(deps: VisionServiceDeps) {
    this.vlm = deps.vlm
    this.queue = deps.queue
    this.imageDeps = deps.imageDeps
    this.compareLongEdge = deps.compareLongEdge
    this.assets = deps.assets
    this.cache = deps.cache
  }

  get cacheSize(): number {
    return this.cache.size
  }

  async ask(
    images: ResolvedImage[],
    prompt: string,
    maxTokens: number,
    opts: AskOptions = {},
  ): Promise<AskResult> {
    const t0 = Date.now()
    const key = buildCacheKey(
      this.vlm.model,
      prompt,
      images.map((i) => i.hash),
    )
    const hit = this.cache.get<{ result: Omit<VisionResult, 'meta'>; usage: VlmUsage | null }>(key)
    if (hit) {
      return { result: hit.result, usage: hit.usage, elapsedMs: Date.now() - t0, cached: true }
    }
    const raw = await this.queue.run(() =>
      this.vlm.describeImages(
        images.map((i) => i.dataUrl),
        prompt,
        maxTokens,
      ),
    )
    // Debug: VLM_DEBUG=1 ghi text thô VLM trả về ra stderr (tối đa 3000 ký
    // tự) để chẩn đoán lỗi parse/tràn token. Mặc định tắt — không log ảnh.
    if (process.env.VLM_DEBUG === '1') {
      console.error(`[vlm-debug] raw (${raw.description.length} chars): ${raw.description.slice(0, 3000)}`)
    }
    const result = parseVisionJson(raw.description)
    this.cache.set(
      key,
      { result, usage: raw.usage },
      {
        imageSha256: images.map((i) => i.hash).join('+'),
        cropKey: opts.cropKey ?? '',
        task: opts.task ?? '',
        promptHash: promptHash(prompt),
        modelVersion: this.vlm.model,
      },
    )
    return { result, usage: raw.usage, elapsedMs: raw.elapsedMs, cached: false }
  }
}
