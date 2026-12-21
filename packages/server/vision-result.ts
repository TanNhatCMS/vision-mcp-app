import { z } from 'zod'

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
    comparison_method: z.enum(['multi-image', 'describe-then-compare']).optional(),
    image: z.object({
      source: z.enum(['base64', 'path', 'url']),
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
})

export type VisionResult = z.infer<typeof visionResultSchema>

// Schema lenient: field thiếu dùng mặc định; box nhận object hoặc mảng.
const boxObjectSchema = z.object({
  x_min: z.number(),
  y_min: z.number(),
  x_max: z.number(),
  y_max: z.number(),
})
const vlmJsonSchema = z
  .object({
    summary: z.string().optional(),
    objects: z
      .array(
        z
          .object({
            label: z.string(),
            box: z.union([boxObjectSchema, z.array(z.number()).length(4), z.null()]).optional(),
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
  .passthrough()

type VlmBoxInput =
  { x_min: number; y_min: number; x_max: number; y_max: number } | number[] | null | undefined

function normalizeBox(
  box: VlmBoxInput,
): { x_min: number; y_min: number; x_max: number; y_max: number } | null {
  if (box === null || box === undefined) return null
  if (Array.isArray(box)) {
    if (box.length !== 4) return null
    return { x_min: box[0], y_min: box[1], x_max: box[2], y_max: box[3] }
  }
  return box
}

const FALLBACK_SUMMARY_TRUNCATED =
  'VLM trả kết quả nhưng JSON bị cắt dở ở giới hạn token nên chỉ trích được một phần — xem uncertainties.'
const FALLBACK_SUMMARY_SYNTAX = 'VLM trả JSON sai cú pháp, không trích được kết quả — xem uncertainties.'
const FALLBACK_SUMMARY_SHAPE =
  'VLM trả JSON không khớp dạng yêu cầu, không trích được kết quả — xem uncertainties.'

const UNCERTAINTY_TRUNCATED =
  'VLM trả JSON bị cắt dở ở trần max_tokens — một phần kết quả có thể thiếu; các field đã trích được vẫn hiển thị.'
const UNCERTAINTY_SYNTAX =
  'VLM trả JSON sai cú pháp, không trích được đầy đủ kết quả — các field khác để trống.'
const UNCERTAINTY_SHAPE = 'VLM trả JSON không khớp shape yêu cầu — các field khác để trống.'

export interface JsonExtract {
  value: unknown | null
  /** true khi text kết thúc giữa chừng với brace/chuỗi chưa đóng → VLM bị cắt ở trần token. */
  truncated: boolean
}
interface ScanInfo {
  stack: Array<'{' | '['>
  inString: boolean
  commas: number[]
  trailingCommas: number[]
  strayCloser: number | null
}

function scanJsonStructure(s: string, end: number): ScanInfo {
  const stack: Array<'{' | '['> = []
  const commas: number[] = []
  const trailingCommas: number[] = []
  let strayCloser: number | null = null
  let inString = false
  let escaped = false
  for (let i = 0; i < end; i++) {
    const ch = s[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch)
      continue
    }
    if (ch === '}' || ch === ']') {
      const expected = ch === '}' ? '{' : '['
      if (stack.length > 0 && stack[stack.length - 1] === expected) stack.pop()
      else if (strayCloser === null) strayCloser = i
      continue
    }
    if (ch === ',') {
      commas.push(i)
      let j = i + 1
      while (j < end && /\s/.test(s[j])) j++
      if (j < end && (s[j] === '}' || s[j] === ']')) trailingCommas.push(i)
    }
  }
  return { stack, inString, commas, trailingCommas, strayCloser }
}

function matchBraces(t: string, start: number): { end: number | null; truncated: boolean } {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < t.length; i++) {
    const ch = t[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return { end: i + 1, truncated: false }
    }
  }
  return { end: null, truncated: true }
}

function repairCandidates(s: string): string[] {
  const out: string[] = []
  const push = (c: string) => {
    if (c !== s && !out.includes(c)) out.push(c)
  }
  const info = scanJsonStructure(s, s.length)
  if (info.inString) push(s + '"')
  if (info.stack.length > 0) {
    const closers = [...info.stack]
      .reverse()
      .map((c) => (c === '{' ? '}' : ']'))
      .join('')
    push(s + closers)
  }
  // Ưu tiên thử đóng container gần vị trí lỗi ở cuối kết quả.
  const commas = [...info.commas].reverse().slice(0, 12)
  for (const cpos of commas) {
    const at = scanJsonStructure(s, cpos)
    if (at.stack.length === 0) continue
    const top = at.stack[at.stack.length - 1]
    push(s.slice(0, cpos) + (top === '{' ? '}' : ']') + s.slice(cpos))
  }
  for (const cpos of info.trailingCommas) push(s.slice(0, cpos) + s.slice(cpos + 1))
  if (info.strayCloser !== null) {
    push(s.slice(0, info.strayCloser) + s.slice(info.strayCloser + 1))
  }
  return out
}

// Parse nguyên văn trước; bản vá chỉ được nhận khi parse được và khớp schema.
function tryParseWithRepairs(candidate: string): unknown | null {
  if (candidate.length > 8000) return null
  try {
    return JSON.parse(candidate)
  } catch {}
  const seen = new Set<string>()
  function attempt(s: string, depth: number): unknown | null {
    try {
      const v: unknown = JSON.parse(s)
      return vlmJsonSchema.safeParse(v).success ? v : null
    } catch {}
    if (depth >= 3 || seen.has(s)) return null
    seen.add(s)
    for (const next of repairCandidates(s)) {
      const v = attempt(next, depth + 1)
      if (v !== null) return v
    }
    return null
  }
  return attempt(candidate, 0)
}

// Bỏ fence markdown ở đầu/cuối text (cả khi chỉ có fence mở vì JSON bị cắt).
function stripFence(t: string): string {
  const full = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)
  if (full) return full[1].trim()
  return t
    .replace(/^```(?:json)?[ \t]*\r?\n?/, '')
    .replace(/\s*```\s*$/, '')
    .trim()
}

export function extractJsonObjectDetailed(text: string): JsonExtract {
  const t = stripFence(text.trim())
  const start = t.indexOf('{')
  if (start === -1) return { value: null, truncated: false }
  const { end, truncated } = matchBraces(t, start)
  const candidate = end !== null ? t.slice(start, end) : t.slice(start)
  return { value: tryParseWithRepairs(candidate), truncated }
}

export function extractJsonObject(text: string): unknown | null {
  return extractJsonObjectDetailed(text).value
}

function extractSummaryField(text: string): string | null {
  const m = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(stripFence(text.trim()))
  if (!m) return null
  try {
    return JSON.parse(`"${m[1]}"`)
  } catch {
    return m[1]
  }
}

function validBox(
  box: { x_min: number; y_min: number; x_max: number; y_max: number } | null | undefined,
  label: string,
  uncertainties: string[],
): { x_min: number; y_min: number; x_max: number; y_max: number } | null {
  if (box === null || box === undefined) return null
  const { x_min, y_min, x_max, y_max } = box
  const ints = [x_min, y_min, x_max, y_max].every((v) => typeof v === 'number' && Number.isFinite(v))
  if (!ints) {
    uncertainties.push(`VLM trả bounding box không phải số cho "${label}" nên đã bỏ tọa độ.`)
    return null
  }
  const rounded = {
    x_min: Math.round(x_min),
    y_min: Math.round(y_min),
    x_max: Math.round(x_max),
    y_max: Math.round(y_max),
  }
  if (
    rounded.x_min < 0 ||
    rounded.x_min > 1000 ||
    rounded.y_min < 0 ||
    rounded.y_min > 1000 ||
    rounded.x_max < 0 ||
    rounded.x_max > 1000 ||
    rounded.y_max < 0 ||
    rounded.y_max > 1000 ||
    rounded.x_min >= rounded.x_max ||
    rounded.y_min >= rounded.y_max
  ) {
    uncertainties.push(
      `VLM trả bounding box không hợp lệ cho "${label}" (${rounded.x_min},${rounded.y_min},${rounded.x_max},${rounded.y_max}) nên đã bỏ tọa độ — không dùng tọa độ này.`,
    )
    return null
  }
  return rounded
}

function validConfidence(value: unknown, uncertainties: string[]): number | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    uncertainties.push('VLM trả confidence ngoài khoảng 0–1 nên đã bỏ giá trị này.')
    return null
  }
  return value
}

export function parseVisionJson(rawText: string): Omit<VisionResult, 'meta'> {
  const uncertainties: string[] = []
  const { value: parsed, truncated } = extractJsonObjectDetailed(rawText)
  if (parsed === null) {
    // Không đổ JSON thô vào summary khi parse thất bại.
    const summaryField = extractSummaryField(rawText)
    if (truncated) {
      return {
        summary: summaryField ?? FALLBACK_SUMMARY_TRUNCATED,
        objects: [],
        ocr_text: '',
        observations: [],
        uncertainties: [...uncertainties, UNCERTAINTY_TRUNCATED],
        confidence: null,
      }
    }
    if (rawText.includes('{')) {
      return {
        summary: summaryField ?? FALLBACK_SUMMARY_SYNTAX,
        objects: [],
        ocr_text: '',
        observations: [],
        uncertainties: [...uncertainties, UNCERTAINTY_SYNTAX],
        confidence: null,
      }
    }
    return {
      summary: rawText.trim().slice(0, 4000),
      objects: [],
      ocr_text: '',
      observations: [],
      uncertainties: [
        ...uncertainties,
        'VLM không trả JSON đúng dạng — toàn bộ text trả về được đưa vào summary, các field khác để trống.',
      ],
      confidence: null,
    }
  }
  const checked = vlmJsonSchema.safeParse(parsed)
  if (!checked.success) {
    const summaryField =
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as Record<string, unknown>).summary === 'string'
        ? ((parsed as Record<string, unknown>).summary as string)
        : null
    return {
      summary: summaryField ?? (truncated ? FALLBACK_SUMMARY_TRUNCATED : FALLBACK_SUMMARY_SHAPE),
      objects: [],
      ocr_text: '',
      observations: [],
      uncertainties: [...uncertainties, truncated ? UNCERTAINTY_TRUNCATED : UNCERTAINTY_SHAPE],
      confidence: null,
    }
  }
  const v = checked.data
  const resultUncertainties = [...(v.uncertainties ?? []), ...uncertainties]
  if (truncated) resultUncertainties.push(UNCERTAINTY_TRUNCATED)
  const objects = (v.objects ?? []).map((o) => ({
    label: o.label,
    box: validBox(normalizeBox(o.box ?? null), o.label, resultUncertainties),
    confidence: o.confidence === undefined ? null : validConfidence(o.confidence, resultUncertainties),
  }))
  return {
    summary: v.summary ?? '',
    objects,
    ocr_text: v.ocr_text ?? '',
    observations: v.observations ?? [],
    uncertainties: resultUncertainties,
    confidence: validConfidence(v.confidence ?? null, resultUncertainties),
  }
}
