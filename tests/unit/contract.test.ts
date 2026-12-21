// Unit: contract — VisionResult (bbox 0–1000) → AnalysisResult (bbox 0–1),
// ocr.blocks tách dòng (bbox null), và KHÔNG base64 nào lọt vào kết quả
// trả cho model (ke-hoach-app.md §7.1).
import { test, expect } from 'bun:test'
import { toAnalysisResult, renderAnalysisText, visionOutputSchema } from '../../packages/server/contract.ts'
import type { VisionResult } from '../../packages/server/vision.ts'

function vision(over: Partial<Omit<VisionResult, 'meta'>> = {}): Omit<VisionResult, 'meta'> {
  return {
    summary: 'A cat.',
    objects: [
      { label: 'cat', box: { x_min: 0, y_min: 0, x_max: 672, y_max: 756 }, confidence: 0.95 },
      { label: 'tail', box: null, confidence: null },
    ],
    ocr_text: 'HELLO\nLine two',
    observations: ['orange fur'],
    uncertainties: ['blurry corner'],
    confidence: 0.9,
    ...over,
  }
}

test('toAnalysisResult: bbox 0–1000 → 0–1 làm tròn 2 chữ số; box null giữ null', () => {
  const out = toAnalysisResult(vision(), 'img_abc', 'detect', 'local-vlm', false)
  expect(out.asset_id).toBe('img_abc')
  expect(out.task).toBe('detect')
  expect(out.model).toBe('local-vlm')
  expect(out.cached).toBe(false)
  expect(out.objects[0].bbox).toEqual([0, 0, 0.67, 0.76])
  expect(out.objects[1].bbox).toBeNull()
  expect(out.objects[0].confidence).toBe(0.95)
  expect(out.objects[1].confidence).toBeNull()
  // Schema contract validate được.
  expect(() =>
    visionOutputSchema.parse({
      ...out,
      meta: {
        model: 'local-vlm',
        usage: null,
        elapsed_ms: 1,
        cached: false,
        image: { source: 'path', bytes: 1, format: 'png', width: 1, height: 1, downscaled: false },
      },
    }),
  ).not.toThrow()
})

test('toAnalysisResult: ocr.blocks tách theo dòng, bbox null, bỏ dòng trống', () => {
  const out = toAnalysisResult(
    vision({ ocr_text: 'HELLO\n\nLine two\n' }),
    'img_abc',
    'ocr',
    'local-vlm',
    true,
  )
  expect(out.ocr.text).toBe('HELLO\n\nLine two\n')
  expect(out.ocr.blocks).toEqual([
    { text: 'HELLO', bbox: null },
    { text: 'Line two', bbox: null },
  ])
  const empty = toAnalysisResult(vision({ ocr_text: '' }), 'img_abc', 'ocr', 'local-vlm', false)
  expect(empty.ocr.blocks).toEqual([])
})

test('renderAnalysisText: summary + OCR + objects 0–1 + uncertainties + confidence', () => {
  const text = renderAnalysisText(toAnalysisResult(vision(), 'img_abc', 'detect', 'local-vlm', false))
  expect(text).toContain('A cat.')
  expect(text).toContain('cat [0.00,0.00,0.67,0.76]')
  expect(text).toContain('tail (không có tọa độ)')
  expect(text).toContain('blurry corner')
  expect(text).toContain('Confidence (VLM tự báo): 0.9')
  const ocrText = renderAnalysisText(toAnalysisResult(vision(), 'img_abc', 'ocr', 'local-vlm', false))
  expect(ocrText).toContain('--- OCR ---')
  expect(ocrText).toContain('HELLO')
})

test('không base64 trong kết quả trả cho model: quét JSON serialize', () => {
  const out = toAnalysisResult(vision(), 'img_abc', 'inspect', 'local-vlm', false)
  const json = JSON.stringify(out)
  expect(json).not.toContain('data:image')
  expect(json).not.toMatch(/data:image\/(png|jpeg|webp);base64/)
  // dataUrl của ảnh không bao giờ nằm trong AnalysisResult.
  expect(json).not.toContain('base64,')
})
